// Exit immediately after the remote transaction commits, before the worker sees its receipt.
import pg from 'pg'
import {processRefund} from '../src/agent/jobs.ts'
const pool=new pg.Pool({connectionString:process.env.DATABASE_URL,options:'-c role=tp_worker'})
await processRefund(pool,async(name,args)=>{
  const response=await fetch(process.env.TEST_MCP!,{method:'POST',headers:{
    authorization:'Bearer worker','content-type':'application/json'},
    body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})})
  if(!response.ok) throw Error('Dispatch failed')
  process.exit(73)
},process.env.TEST_ORG!)
throw Error('Expected interrupted submission')
