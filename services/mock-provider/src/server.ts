import { simulator } from './app.ts'
simulator(process.env.MOCK_NAME ?? 'Mock A').listen(Number(process.env.PORT ?? 4101), process.env.HOST ?? '127.0.0.1')

