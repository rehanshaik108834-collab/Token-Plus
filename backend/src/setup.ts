import {migratePostgres} from './migrate.ts'
if (!process.env.DATABASE_URL) throw Error('DATABASE_URL required')
await migratePostgres(process.env.DATABASE_URL)
