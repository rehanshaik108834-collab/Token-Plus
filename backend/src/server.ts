import { gateway } from './app.ts'
gateway([process.env.MOCK_A ?? 'http://127.0.0.1:4101',process.env.MOCK_B ?? 'http://127.0.0.1:4102'])
  .listen(Number(process.env.PORT ?? 4100),process.env.HOST ?? '127.0.0.1')
