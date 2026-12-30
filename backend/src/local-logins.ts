import {randomBytes} from 'node:crypto'
import {readFile,writeFile} from 'node:fs/promises'
import pg from 'pg'

// Local Compose only. Each runtime mounts just its own password file read-only.
export async function provisionLocalLogins(connectionString:string){
  const client=new pg.Client({connectionString})
  await client.connect()
  try {
    for(const service of ['gateway','worker']){
      const role='tp_'+service
      const file='/run/tp/'+service+'/pgpass'
      const prefix='db:5432:tokenplus:'+role+':'
      try {
        await writeFile(file,prefix+randomBytes(32).toString('hex')+'\n',{flag:'wx',mode:0o600})
      } catch(error){
        if((error as NodeJS.ErrnoException).code!=='EEXIST') throw error
      }
      const line=(await readFile(file,'utf8')).trim()
      const password=line.slice(prefix.length)
      if(!line.startsWith(prefix) || !/^[a-f0-9]{64}$/.test(password)) throw Error('Invalid local credential')
      // PostgreSQL ALTER ROLE takes a literal. Only generated hex and fixed role names enter it.
      await client.query("ALTER ROLE "+role+" PASSWORD '"+password+"'")
    }
  } finally { await client.end() }
}
