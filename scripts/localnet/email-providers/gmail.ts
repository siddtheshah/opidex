import { appPasswordProvider } from './app-password.ts'

/** Does not sign the copy in the sender's own inbox, only the one that leaves for another mailbox. */
export const gmail = appPasswordProvider({
  name: 'Gmail',
  domains: ['gmail.com'],
  smtp: { host: 'smtp.gmail.com', port: 465, secure: true },
  imap: { host: 'imap.gmail.com', port: 993, secure: true },
  keyNames: ['20260707', '20251104'],
  passwordHelp: 'Use an app password from https://myaccount.google.com/apppasswords, not the password of the Google account',
})
