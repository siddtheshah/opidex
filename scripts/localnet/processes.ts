import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname } from 'node:path'

const require = createRequire(import.meta.url)

export interface RunningNode {
  url: string
  stop(): Promise<void>
}

/** Starts the npm-packaged anvil. Port 0 picks a free port. */
export async function startAnvil(port = 0): Promise<RunningNode> {
  const arch = { x64: 'amd64', arm64: 'arm64' }[process.arch as string]
  if (!arch) throw new Error(`anvil has no build for ${process.arch}`)
  const extension = process.platform === 'win32' ? '.exe' : ''
  const wrapper = createRequire(require.resolve('@foundry-rs/anvil/package.json'))
  const binary = wrapper.resolve(`@foundry-rs/anvil-${process.platform}-${arch}/bin/anvil${extension}`)
  return startNode(binary, ['--host', '127.0.0.1', '--port', String(port)], /Listening on (\S+)/)
}

/** Starts arlocal, a local Arweave gateway. Its data directory is wiped on every start. */
export async function startArlocal(port: number, dataDirectory: string): Promise<RunningNode> {
  const directory = dirname(dataDirectory)
  await mkdir(directory, { recursive: true })
  const script = `
    const { default: ArLocal } = await import(${JSON.stringify(import.meta.resolve('arlocal'))})
    await new (ArLocal.default ?? ArLocal)(${port}, false, ${JSON.stringify(dataDirectory)}).start()
    console.log('Listening on 127.0.0.1:${port}')`
  // arlocal writes a log file to its working directory, so keep that out of the repository root.
  return startNode(process.execPath, ['--input-type=module', '-e', script], /Listening on (\S+)/, directory)
}

async function startNode(command: string, args: string[], ready: RegExp, cwd?: string): Promise<RunningNode> {
  const child = spawn(command, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] })
  const kill = () => child.kill()
  process.once('exit', kill)
  let output = ''
  const address = await new Promise<string>((resolve, reject) => {
    const inspect = (chunk: Buffer) => {
      output += chunk
      const match = ready.exec(output)
      if (match?.[1]) resolve(match[1])
    }
    child.stdout.on('data', inspect)
    child.stderr.on('data', inspect)
    child.once('error', reject)
    child.once('exit', (code) => reject(new Error(`${command} exited with ${code}:\n${output}`)))
  })
  // Keep draining, so a full pipe cannot stall the node, without holding the log in memory.
  for (const stream of [child.stdout, child.stderr]) stream.removeAllListeners('data').resume()
  return {
    url: `http://${address}`,
    async stop() {
      process.off('exit', kill)
      if (child.exitCode !== null || child.signalCode !== null) return
      const exited = once(child, 'exit')
      child.kill()
      await exited
    },
  }
}
