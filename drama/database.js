import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { randomBytes } from 'node:crypto'
import pg from 'pg'

const run = promisify(execFile)
export const home = resolve(process.env.DRAMA_DATA || '.data')
export const media = join(home, 'media')
const data = join(home, 'postgres')
const bin = resolve('node_modules/@embedded-postgres/windows-x64/native/bin')
const passwordFile = join(home, 'database.key')
const port = Number(process.env.DRAMA_DB_PORT || 55432)
const command = (exe, args) => run(join(bin, exe + '.exe'), args, {
  windowsHide: true, env: { ...process.env, PGCLIENTENCODING: 'UTF8' }
})
const control = (...args) => command('pg_ctl', ['-D', data, ...args])

export async function startDatabase() {
  mkdirSync(media, { recursive: true })
  if (!existsSync(join(data, 'PG_VERSION'))) {
    writeFileSync(passwordFile, randomBytes(32).toString('hex'))
    await command('initdb', ['-D', data, '-U', 'drama', '--encoding=UTF8',
      '--locale=C', '--auth=scram-sha-256', '--pwfile=' + passwordFile])
  }
  const password = readFileSync(passwordFile, 'utf8')
  const pool = new pg.Pool({
    host: '127.0.0.1', port, user: 'drama', password, database: 'postgres',
    connectionTimeoutMillis: 4000, max: 6
  })
  pool.on('error', error => console.error(error.message))
  const running = await control('status').then(() => true, error => {
    if (error.code !== 3) throw error
    return false
  })
  if (!running) {
    // On Windows the server can inherit pg_ctl's pipe handles and keep them open.
    await new Promise((resolve, reject) => {
      const child = spawn(join(bin, 'pg_ctl.exe'), [
        '-D', data, 'start', '-w', '-l', join(home, 'postgres.log'),
        '-o', '-h 127.0.0.1 -p ' + port
      ], { windowsHide: true, stdio: 'ignore' })
      child.on('error', reject)
      child.on('exit', code => code === 0 ? resolve() :
        reject(new Error('数据库启动失败，请查看 ' + join(home, 'postgres.log'))))
    })
  }
  async function stop() {
    await pool.end()
    await control('stop', '-w', '-m', 'fast')
  }
  try {
    const result = await pool.query('SHOW data_directory')
    if (resolve(result.rows[0].data_directory).toLowerCase() !== data.toLowerCase()) {
      throw new Error('数据库目录不匹配，请检查本机端口。')
    }
    await pool.query(readFileSync('schema.sql', 'utf8'))
    return { pool, stop }
  } catch (error) {
    if (!running) await stop()
    throw error
  }
}

export async function transaction(pool, work) {
  const db = await pool.connect()
  try {
    await db.query('BEGIN')
    await db.query('SELECT pg_advisory_xact_lock(715308)')
    const result = await work(db)
    await db.query('COMMIT')
    return result
  } catch (error) {
    await db.query('ROLLBACK')
    throw error
  } finally {
    db.release()
  }
}
