import {randomBytes} from 'node:crypto'
import {readFile,writeFile} from 'node:fs/promises'
import pg from 'pg'

async function readPassword(service:string){
  const prefix='db:5432:tokenplus:tp_'+service+':'
  const line=(await readFile('/run/tp/'+service+'/pgpass','utf8')).trim()
  const password=line.slice(prefix.length)
  if(!line.startsWith(prefix) || !/^[a-f0-9]{64}$/.test(password)) throw Error('Invalid local credential')
  return password
}

export function runtimeConnection(connectionString:string){
  const service=process.env.TP_LOCAL_SERVICE
  if(!service) return {connectionString}
  if(service!=='gateway' && service!=='worker' && service!=='orders') throw Error('Unknown local service')
  const user='tp_'+service
  if(connectionString!=='postgres://'+user+'@db:5432/tokenplus') throw Error('Unexpected local database target')
  return {host:'db',port:5432,database:'tokenplus',user,password:()=>readPassword(service)}
}

// Local Compose only. Each runtime mounts just its own password file read-only.
export async function provisionLocalLogins(connectionString:string){
  const client=new pg.Client({connectionString})
  await client.connect()
  try {
    // Never silently regenerate a lost key while credentials depend on it.
    const file='/run/tp/gateway/vault.key'
    try {
      await readFile(file)
    } catch(error){
      if((error as NodeJS.ErrnoException).code!=='ENOENT') throw error
      const stored=await client.query('SELECT 1 FROM provider_secrets LIMIT 1')
      if(stored.rowCount) throw Error('Restore the gateway vault key before starting')
      try { await writeFile(file,randomBytes(32),{flag:'wx',mode:0o600}) }
      catch(e){ if((e as NodeJS.ErrnoException).code!=='EEXIST') throw e }
    }
    if((await readFile(file)).length!==32) throw Error('Invalid local vault key')
    for(const service of ['gateway','worker','orders']){
      const role='tp_'+service
      const file='/run/tp/'+service+'/pgpass'
      const prefix='db:5432:tokenplus:'+role+':'
      try {
        await writeFile(file,prefix+randomBytes(32).toString('hex')+'\n',{flag:'wx',mode:0o600})
      } catch(error){
        if((error as NodeJS.ErrnoException).code!=='EEXIST') throw error
      }
      if(service!=='orders'){
        const path='/run/tp/'+service+'/orders.token'
        try{await writeFile(path,randomBytes(32).toString('hex'),{flag:'wx',mode:0o600})}
        catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST') throw e}
        await writeFile('/run/tp/orders/'+service+'.token',await readFile(path),{mode:0o600})
      }
      const password=await readPassword(service)
      // PostgreSQL ALTER ROLE takes a literal. Only generated hex and fixed role names enter it.
      await client.query("ALTER ROLE "+role+" PASSWORD '"+password+"'")
    }
  } finally { await client.end() }
}
