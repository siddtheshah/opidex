// Runs one arlocal gateway on loopback: node arlocal-node.ts <port> <data directory>
import buffer from 'node:buffer'
import { once } from 'node:events'
import { createServer, type Server } from 'node:net'
import { join } from 'node:path'

const port = Number(process.argv[2])
const directory = process.argv[3]
if (!Number.isInteger(port) || !directory) throw new Error('Usage: arlocal-node.ts <port> <data directory>')

// arlocal wipes its data before it binds, so make sure the port is free first.
const probe = createServer().listen(port, '127.0.0.1')
await once(probe, 'listening')
probe.close()
await once(probe, 'close')

// An old dependency of arlocal needs this constructor, which Node.js 26 no longer has.
if (!('SlowBuffer' in buffer)) {
  Object.assign(buffer, { SlowBuffer: function SlowBuffer(size: number) { return Buffer.allocUnsafeSlow(size) } })
}
const { default: arlocalModule } = await import('arlocal')

type ArLocalClass = typeof arlocalModule
const ArLocal = (arlocalModule as unknown as { default?: ArLocalClass }).default ?? arlocalModule
const gateway = new ArLocal(port, false, join(directory, 'db'))

// arlocal has no host option and would otherwise listen on every network interface.
const { app } = gateway as unknown as { app: { listen(...args: unknown[]): Server } }
const listen = app.listen.bind(app)
app.listen = (listenPort, onListening) => listen(listenPort, '127.0.0.1', onListening)

await gateway.start()
const server = gateway.getServer() as Server
if (!server.listening) await once(server, 'listening')
const address = server.address()
if (typeof address !== 'object' || address?.address !== '127.0.0.1') throw new Error('arlocal is not limited to loopback')
console.log(`Listening on 127.0.0.1:${port}`)
