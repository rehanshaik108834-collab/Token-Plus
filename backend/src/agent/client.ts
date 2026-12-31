import {randomUUID} from 'node:crypto'
import {readFile} from 'node:fs/promises'

export type Tool=(name:string,args:Record<string,unknown>)=>Promise<any>
export async function orderClient(service:'gateway'|'worker'):Promise<Tool>{
  const url=process.env.ORDERS_URL
  if(!url) throw Error('Missing order service')
  const token=await readFile('/run/tp/'+service+'/orders.token','utf8')
  return async(name,args)=>{
    const id=randomUUID()
    const response=await fetch(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(1800),
      headers:{authorization:'Bearer '+token,'content-type':'application/json',accept:'application/json, text/event-stream','MCP-Protocol-Version':'2025-06-18'},
      body:JSON.stringify({jsonrpc:'2.0',method:'tools/call',id,params:{name,arguments:args}})})
    if(!response.ok) throw Error('Order service unavailable')
    const msg=await response.json()
    if(msg.id!==id||!msg.result?.structuredContent) throw Error('Missing receipt')
    return msg.result.structuredContent
  }
}
