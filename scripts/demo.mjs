import {spawn} from 'node:child_process'
const children=[]
function start(file,args=[],env={}){
  const child=spawn(process.execPath,[file,...args],{stdio:'inherit',env:{...process.env,...env}})
  children.push(child)
  child.once('exit',code=>{
    if(!closing) shutdown(code??1)
  })
}
let closing=false
function shutdown(code){
  closing=true
  for(const child of children) child.kill()
  process.exitCode=code
}
process.on('SIGINT',()=>shutdown(0))
process.on('SIGTERM',()=>shutdown(0))
function app(path,port,env={}){
  start('--import',['tsx',path],{HOST:'127.0.0.1',PORT:String(port),...env})
}
if(!process.argv.includes('--backup-only')) app('services/mock-provider/src/server.ts',4101,{MOCK_NAME:'Mock A'})
app('services/mock-provider/src/server.ts',4102,{MOCK_NAME:'Mock B'})
app('backend/src/server.ts',4100,{MOCK_A:'http://127.0.0.1:4101',MOCK_B:'http://127.0.0.1:4102'})
start('frontend/node_modules/vite/bin/vite.js',['frontend','--host','127.0.0.1','--port','5173','--strictPort'])
