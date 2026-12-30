import {provisionLocalLogins} from './local-logins.ts'
import {migratePostgres} from './migrate.ts'
if (!process.env.DATABASE_URL) throw Error('DATABASE_URL required')
await migratePostgres(process.env.DATABASE_URL)
if(process.env.PROVISION_LOCAL_LOGINS==='1') await provisionLocalLogins(process.env.DATABASE_URL)
