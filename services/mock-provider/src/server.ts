import { simulator } from './app.ts'
import {shutdownTraces} from '@tp/tracing'
const server=simulator(process.env.MOCK_NAME ?? 'Mock A',Number(process.env.MOCK_DELAY ?? 40)).listen(Number(process.env.PORT ?? 4101), process.env.HOST ?? '127.0.0.1')
for(const signal of ['SIGINT','SIGTERM']) process.once(signal,()=>{
  server.close(()=>void shutdownTraces())
})

