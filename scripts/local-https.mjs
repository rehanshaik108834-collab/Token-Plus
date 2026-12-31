// Test clients trust only the disposable proxy CA. Leave OS trust unchanged.
import {execFileSync} from 'node:child_process'
import {request} from 'node:https'

let ca
export function get(path,body,key,fault,noStore=false){
  ca??=execFileSync('docker',['compose','exec','-T','edge','cat','/data/caddy/pki/authorities/local/root.crt'])
  return new Promise((resolve,reject)=>{
    const headers={Host:'localhost','Content-Type':'application/json'}
    if(fault) headers['X-Demo-Fault']=fault
    if(key) headers.Authorization='Bearer '+key
    if(noStore) headers['Cache-Control']='no-store'
    const r=request({host:'127.0.0.1',servername:'localhost',port:Number(process.env.TP_HTTPS||4443),
      path,ca,method:body?'POST':'GET',headers},resolve)
    r.setTimeout(12000,()=>r.destroy(Error('HTTPS timeout')))
    r.on('error',reject)
    r.end(body?JSON.stringify(body):undefined)
  })
}
export async function read(r){
  let data=''
  for await(const chunk of r) data+=chunk
  return data
}
