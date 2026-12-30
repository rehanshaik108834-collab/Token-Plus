import pg from 'pg'
import {readFile,readdir} from 'node:fs/promises'
import {createHash} from 'node:crypto'

const folder = new URL('../migrations/', import.meta.url)
export async function migrate(client: {query(sql:string,values?:unknown[]):Promise<{rows:any[]}>}) {
  await client.query('BEGIN')
  try {
    await client.query('CREATE TABLE IF NOT EXISTS schema_versions(name text PRIMARY KEY, digest text NOT NULL)')
    await client.query('LOCK TABLE schema_versions IN EXCLUSIVE MODE')
    for (const file of (await readdir(folder)).filter(f=>/^\d+_\w+\.sql$/.test(f)).sort()) {
      const sql = await readFile(new URL(file,folder),'utf8')
      const digest = createHash('sha256').update(sql).digest('hex')
      const {rows} = await client.query('SELECT digest FROM schema_versions WHERE name=$1',[file])
      if(rows.length) {
        if(rows[0].digest !== digest) throw Error('Applied migration changed: '+file)
        continue
      }
      // Migrations in this prototype contain plain DDL only.
      for (const statement of sql.split(';').filter(s=>s.trim())) await client.query(statement)
      await client.query('INSERT INTO schema_versions VALUES ($1,$2)',[file,digest])
    }
    await client.query('COMMIT')
  } catch(error) {
    await client.query('ROLLBACK')
    throw error
  }
}

export async function migratePostgres(url:string) {
  const client=new pg.Client({connectionString:url})
  await client.connect()
  try {
    await client.query('SELECT pg_advisory_lock(782492)')
    await migrate(client)
  } finally { await client.end() }
}
