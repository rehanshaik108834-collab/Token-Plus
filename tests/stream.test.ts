import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Server } from 'node:http'
import { once } from 'node:events'
import { gateway } from '../backend/src/app.ts'
import { simulator } from '../services/mock-provider/src/app.ts'

test('local streaming gateway', async t=>{
  const servers:Server[]=[]
  t.after(()=>{for(const s of servers){s.close();s.closeAllConnections()}})
  async function start(s:Server) {
    servers.push(s)
    await once(s,'listening')
    const addr = s.address()
    if (!addr || typeof addr==='string') throw Error('no address')
    return 'http://127.0.0.1:'+addr.port
  }
  const primary = simulator('Mock A',1).listen(0,'127.0.0.1')
  const a = await start(primary)
  const secondary = simulator('Mock B',1).listen(0,'127.0.0.1')
  const b = await start(secondary)
  const url = await start(gateway([a,b]).listen(0,'127.0.0.1'))
  function send(model='support'){
    return fetch(url+'/v1/chat/completions',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({model,stream:true,messages:[{role:'user',content:'Return policy?'}]})})
  }
  assert.equal((await send('unapproved')).status,400)
  const first = await send()
  assert.equal(first.headers.get('x-attempts'),'1')
  assert.match(await first.text(),/Mock A[\s\S]*\[DONE\]/)
  primary.close();primary.closeAllConnections()
  const backup = await send()
  assert.equal(backup.headers.get('x-attempts'),'2')
  assert.match(await backup.text(),/Mock B[\s\S]*\[DONE\]/)
  secondary.close();secondary.closeAllConnections()
  assert.equal((await send()).status,503)
})
