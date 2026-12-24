// Minimal PostgreSQL protocol v3 client for the local reference product only.
// Not a production driver: no TLS, COPY, pipelining or LISTEN. A real product supplies its own pool.
import net from 'node:net';
import { createHash, createHmac, pbkdf2Sync, randomBytes, timingSafeEqual } from 'node:crypto';

const cstr = value => {
  if (value.includes('\0')) throw new Error('NUL is not allowed');
  return Buffer.from(value + '\0');
};
const int32 = value => { const b = Buffer.alloc(4); b.writeInt32BE(value); return b; };
const int16 = value => { const b = Buffer.alloc(2); b.writeUInt16BE(value); return b; };
const frame = (type, ...parts) => {
  const body = Buffer.concat(parts);
  return Buffer.concat([Buffer.from(type), int32(body.length + 4), body]);
};
const hmac = (key, value) => createHmac('sha256', key).update(value).digest();

export class PostgresError extends Error {
  constructor(fields) { super(fields.M ?? 'postgres error'); this.name = 'PostgresError'; this.code = fields.C; }
}

// int8 and numeric stay as text, like common drivers, to avoid silent precision loss.
function decode(oid, text) {
  if (text === null) return null;
  switch (oid) {
    case 16: return text === 't';
    case 21: case 23: case 26: case 700: case 701: return Number(text);
    case 114: case 3802: return JSON.parse(text);
    case 1184: return new Date(text.replace(' ', 'T').replace(/([+-]\d{2})$/, '$1:00'));
    default: return text;
  }
}
function encode(value) {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

export class Connection {
  #socket; #buffer = Buffer.alloc(0); #current = null; #tail = Promise.resolve(); #failure = null;
  status = 'I';
  get dead() { return this.#failure !== null; }

  static async open(options) {
    const connection = new Connection();
    await connection.#start(options);
    return connection;
  }

  #start({ host, port = 5432, user, password, database, connectTimeoutMs = 5000, parameters = {} }) {
    return new Promise((resolve, reject) => {
      const socket = this.#socket = net.connect({ host, port });
      const timer = setTimeout(() => socket.destroy(new Error('postgres connection timed out')), connectTimeoutMs);
      const fail = error => {
        this.#failure ??= error;
        clearTimeout(timer);
        const current = this.#current; this.#current = null;
        current?.reject(error); reject(error);
      };
      socket.setNoDelay(true);
      socket.on('error', fail);
      socket.on('close', () => fail(new Error('postgres connection closed')));
      socket.on('data', chunk => {
        try { this.#receive(chunk); } catch (error) { socket.destroy(error); }
      });
      socket.on('connect', () => {
        const pairs = { user, database, client_encoding: 'UTF8', TimeZone: 'UTC', DateStyle: 'ISO', ...parameters };
        const body = Buffer.concat([int32(196608), ...Object.entries(pairs).flatMap(([k, v]) => [cstr(k), cstr(String(v))]), Buffer.from([0])]);
        socket.write(Buffer.concat([int32(body.length + 4), body]));
      });
      const handshake = { password, verified: false };
      this.#current = {
        rows: [], error: null, handshake,
        resolve: () => { clearTimeout(timer); resolve(); },
        reject: error => { clearTimeout(timer); reject(error); },
      };
    });
  }

  #authenticate(body) {
    const state = this.#current.handshake, code = body.readInt32BE(0), data = body.subarray(4);
    if (code === 0) {
      if (!state.verified) throw new Error('server skipped SCRAM authentication');
    } else if (code === 10) {
      if (!data.toString().split('\0').includes('SCRAM-SHA-256')) throw new Error('SCRAM-SHA-256 is required');
      state.nonce = randomBytes(18).toString('base64');
      state.first = 'n=,r=' + state.nonce;
      const initial = Buffer.from('n,,' + state.first);
      this.#socket.write(frame('p', cstr('SCRAM-SHA-256'), int32(initial.length), initial));
    } else if (code === 11) {
      const serverFirst = data.toString();
      const { r, s, i } = Object.fromEntries(serverFirst.split(',').map(x => [x[0], x.slice(2)]));
      const iterations = Number(i);
      if (!r?.startsWith(state.nonce) || r === state.nonce || !(iterations >= 4096 && iterations <= 1e6)) throw new Error('invalid SCRAM challenge');
      const salted = pbkdf2Sync(state.password, Buffer.from(s, 'base64'), iterations, 32, 'sha256');
      const clientKey = hmac(salted, 'Client Key'), storedKey = createHash('sha256').update(clientKey).digest();
      const withoutProof = 'c=biws,r=' + r, message = [state.first, serverFirst, withoutProof].join(',');
      const signature = hmac(storedKey, message), proof = Buffer.from(clientKey.map((x, n) => x ^ signature[n]));
      state.serverSignature = hmac(hmac(salted, 'Server Key'), message);
      this.#socket.write(frame('p', Buffer.from(withoutProof + ',p=' + proof.toString('base64'))));
    } else if (code === 12) {
      const received = Buffer.from(/^v=([^,]+)/.exec(data.toString())?.[1] ?? '', 'base64');
      if (received.length !== 32 || !timingSafeEqual(received, state.serverSignature)) throw new Error('invalid SCRAM server signature');
      state.verified = true;
    } else throw new Error('unsupported postgres authentication method');
  }

  #receive(chunk) {
    this.#buffer = this.#buffer.length ? Buffer.concat([this.#buffer, chunk]) : chunk;
    while (this.#buffer.length >= 5) {
      const size = this.#buffer.readInt32BE(1) + 1;
      if (this.#buffer.length < size) return;
      const type = String.fromCharCode(this.#buffer[0]), body = this.#buffer.subarray(5, size);
      this.#buffer = this.#buffer.subarray(size);
      this.#message(type, body);
    }
  }

  #message(type, body) {
    const current = this.#current;
    if (type === 'E') {
      const fields = Object.fromEntries(body.toString().split('\0').filter(Boolean).map(x => [x[0], x.slice(1)]));
      if (!current || current.handshake) throw new PostgresError(fields);
      // The protocol always ends with ReadyForQuery; settle only then so the session stays usable.
      current.error ??= new PostgresError(fields);
    } else if (type === 'R') this.#authenticate(body);
    else if (type === 'T') {
      let offset = 2; current.columns = [];
      for (let n = body.readUInt16BE(0); n > 0; n--) {
        const end = body.indexOf(0, offset);
        current.columns.push({ name: body.toString('utf8', offset, end), oid: body.readUInt32BE(end + 7) });
        offset = end + 19;
      }
    } else if (type === 'D') {
      let offset = 2; const row = {};
      for (const { name, oid } of current.columns) {
        const length = body.readInt32BE(offset); offset += 4;
        row[name] = decode(oid, length < 0 ? null : body.toString('utf8', offset, offset + length));
        offset += Math.max(length, 0);
      }
      current.rows.push(row);
    } else if (type === 'Z') {
      this.status = String.fromCharCode(body[0]);
      this.#current = null;
      if (current?.error) current.reject(current.error); else current?.resolve({ rows: current.rows });
    }
  }

  #send(message) {
    const run = () => new Promise((resolve, reject) => {
      if (this.#failure) { reject(this.#failure); return; }
      this.#current = { rows: [], columns: [], error: null, resolve, reject };
      this.#socket.write(message);
    });
    const result = this.#tail.then(run);
    this.#tail = result.catch(() => {});
    return result;
  }

  async query(sql, values = []) {
    const encoded = values.map(value => {
      const text = encode(value);
      if (text === null) return int32(-1);
      const bytes = Buffer.from(text);
      return Buffer.concat([int32(bytes.length), bytes]);
    });
    return this.#send(Buffer.concat([
      frame('P', cstr(''), cstr(sql), int16(0)),
      frame('B', cstr(''), cstr(''), int16(0), int16(encoded.length), ...encoded, int16(0)),
      frame('D', Buffer.from('P'), cstr('')), frame('E', cstr(''), int32(0)), frame('S'),
    ]));
  }

  /** Several statements, no parameters. Used for migration files. */
  async exec(sql) { await this.#send(frame('Q', cstr(sql))); }

  close() { if (!this.dead) this.#socket.end(frame('X')); }
  destroy() { this.#socket.destroy(); }
}

export class Pool {
  #idle = []; #waiting = []; #size = 0; #closed = false;
  constructor(options) { this.options = options; this.max = options.max ?? 10; }

  async connect() {
    if (this.#closed) throw new Error('pool is closed');
    let connection;
    while ((connection = this.#idle.pop())) {
      if (!connection.dead) return this.#lease(connection);
      this.#size--;
    }
    if (this.#size >= this.max) return new Promise((resolve, reject) => this.#waiting.push({ resolve, reject }));
    this.#size++;
    try { return this.#lease(await Connection.open(this.options)); }
    catch (error) { this.#size--; this.#next(); throw error; }
  }

  #next() {
    const waiter = this.#waiting.shift();
    if (waiter) this.connect().then(waiter.resolve, waiter.reject);
  }

  #lease(connection) {
    let released = false;
    return {
      query: (sql, values) => released ? Promise.reject(new Error('session was released')) : connection.query(sql, values),
      exec: sql => released ? Promise.reject(new Error('session was released')) : connection.exec(sql),
      destroy: () => connection.destroy(),
      release: () => {
        if (released) return;
        released = true;
        // Never hand an open or failed transaction to the next caller.
        if (connection.dead || connection.status !== 'I' || this.#closed) { connection.destroy(); this.#size--; }
        else this.#idle.push(connection);
        this.#next();
      },
    };
  }

  async query(sql, values) {
    const client = await this.connect();
    try { return await client.query(sql, values); } finally { client.release(); }
  }

  async end() {
    this.#closed = true;
    for (const waiter of this.#waiting.splice(0)) waiter.reject(new Error('pool is closed'));
    for (const connection of this.#idle.splice(0)) connection.close();
  }
}

export function parseDatabaseUrl(value, password) {
  const url = new URL(value);
  if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') throw new Error('invalid database URL');
  return {
    host: url.hostname, port: Number(url.port || 5432), user: decodeURIComponent(url.username),
    password: password ?? decodeURIComponent(url.password), database: url.pathname.slice(1),
  };
}
