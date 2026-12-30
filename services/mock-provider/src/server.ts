import { simulator } from './app.ts'
simulator(process.env.MOCK_NAME ?? 'Mock A',Number(process.env.MOCK_DELAY ?? 40)).listen(Number(process.env.PORT ?? 4101), process.env.HOST ?? '127.0.0.1')

