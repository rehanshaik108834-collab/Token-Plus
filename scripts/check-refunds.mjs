// Isolated Compose stack only. The fixture owns its own order server and test identities.
import {execFileSync} from 'node:child_process'
const compose=(...args)=>execFileSync('docker',['compose',...args],{stdio:'inherit'})
compose('stop','worker')
try{
  compose('run','--rm','--no-deps','migrate','node','--import','tsx','--test','backend/tests/agent.integration.ts')
}finally{compose('start','worker')}
