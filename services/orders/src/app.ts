import express from 'express'
import type pg from 'pg'
import {readOrder,submission,mcp,type Tools} from '../../../packages/contracts/src/mcp.ts'

export function orders(pool:pg.Pool,tokens:{gateway:string;worker:string},fail=()=>false){
  const app=express()
  app.use(express.json({limit:'16kb'}))
  app.get('/ready',async(_,res)=>{
    const ready=await pool.query('SELECT id FROM store.orders LIMIT 0').then(()=>true,()=>false)
    res.status(ready?200:503).json({ready})
  })
  app.post('/mcp',async(req,res)=>{
    const auth=req.get('authorization')
    const worker=auth==='Bearer '+tokens.worker
    if(req.get('origin')||(!worker&&auth!=='Bearer '+tokens.gateway)) return void res.sendStatus(403)
    const tools:Tools=worker?{read_order:readOrder,apply_refund:submission,lookup_refund:submission}:{read_order:readOrder}
    const result=await mcp(req.body,tools,async(name,a)=>{
      const db=await pool.connect()
      try{
        await db.query('BEGIN')
        const scope=[a.org,a.project,a.customer]
        if(name==='read_order'&&!worker)
          await db.query('INSERT INTO store.orders(org,project,customer,demo_org) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING',[...scope,a.demo?a.org:null])
        const order=(await db.query('SELECT id,balance,demo_org FROM store.orders WHERE org=$1 AND project=$2 AND customer=$3 FOR UPDATE',scope)).rows[0]
        const run=async()=>{
          if(!order) return {result:'denied'}
          if(name==='read_order') return order
          if(a.order!==order.id) return {result:'denied'}
          const old=(await db.query('SELECT * FROM store.receipts WHERE operation=$1',[a.operation])).rows[0]
          if(old&&(old.order_id!==a.order||old.amount!==a.amount||old.reason!==a.reason)) return {result:'denied'}
          if(name==='lookup_refund'||old?.result==='paid'||old?.attempt>=a.attempt)
            return old?{result:old.result,attempt:old.attempt,balance:old.balance}:{result:'unknown'}
          if(a.attempt===2&&old?.result!=='unchanged'||a.expires<=Date.now()||order.balance<a.amount)
            return {result:'denied'}
          const result=(order.demo_org&&a.attempt===1)||fail()?'unchanged':'paid'
          const balance=order.balance-(result==='paid'?a.amount:0)
          if(result==='paid') await db.query('UPDATE store.orders SET balance=$2 WHERE id=$1',[a.order,balance])
          const values=[a.operation,a.order,a.amount,a.reason,a.attempt,result,balance]
          if(old) await db.query('UPDATE store.receipts SET attempt=$2,result=$3,balance=$4,recorded_at=now() WHERE operation=$1',[a.operation,a.attempt,result,balance])
          else await db.query('INSERT INTO store.receipts VALUES ($1,$2,$3,$4,$5,$6,$7)',values)
          return {result,attempt:a.attempt,balance}
        }
        const reply=await run()
        await db.query('COMMIT')
        return reply
      }catch(e){await db.query('ROLLBACK');throw e}finally{db.release()}
    })
    if(result) res.json(result)
    else res.sendStatus(202)
  })
  app.get('/mcp',(_,res)=>{res.sendStatus(405)})
  return app
}
