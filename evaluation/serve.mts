import {simulator} from '../services/mock-provider/src/app.ts'
import {spawn} from 'node:child_process'
import {once} from 'node:events'

const servers=[simulator('Mock A',40).listen(4181,'127.0.0.1'),simulator('Mock B',40).listen(4182,'127.0.0.1')]
try{
  await Promise.all(servers.map(s=>once(s,'listening')))
  const child=spawn(process.env.PYTHON??'python',['evaluation/meals.py',...process.argv.slice(2)],{stdio:'inherit'})
  const [code]=await once(child,'exit')
  process.exitCode=code??1
}finally{for(const s of servers) s.close()}
