// Inkognito (#250): split-Instanz ersetzt storage.* durch eigene IndexedDB

const INCOGNITO = !!chrome.extension?.inIncognitoContext;
const STASH_TITLE = INCOGNITO ? 'stash-title-incognito' : 'stash-title';
const INCOGNITO_SEED = ['workspaces', 'token', 'muteStash', 'unloadAfter'];

function useIncognitoStorage(init) {
  const real = { local: chrome.storage.local, session: chrome.storage.session };
  const req = (r) =>
    new Promise((ok, fail) => {
      r.onsuccess = () => ok(r.result);
      r.onerror = () => fail(r.error);
    });
  const done = (tx) =>
    new Promise((ok, fail) => {
      tx.oncomplete = () => ok();
      tx.onerror = tx.onabort = () => fail(tx.error);
    });
  const write = (db, stores, fn) => {
    const tx = db.transaction(stores, 'readwrite');
    fn(tx);
    return done(tx);
  };
  const open = () => {
    const r = indexedDB.open('incognito', 1);
    r.onupgradeneeded = () => ['local', 'session', 'meta'].forEach((s) => r.result.createObjectStore(s));
    return req(r);
  };

  async function start(db) {
    const meta = (key) => req(db.transaction('meta').objectStore('meta').get(key));
    const { incognitoRun } = await real.session.get('incognitoRun');
    if (!incognitoRun || incognitoRun !== (await meta('run'))) {
      const run = incognitoRun || crypto.randomUUID();
      await write(db, ['session', 'meta'], (tx) => {
        tx.objectStore('session').clear();
        tx.objectStore('meta').put(run, 'run');
      });
      if (!incognitoRun) await real.session.set({ incognitoRun: run });
    }
    if (await meta('seeded')) return;
    const seed = await real.local.get(INCOGNITO_SEED);
    await write(db, ['local', 'meta'], (tx) => {
      for (const [k, v] of Object.entries(seed)) tx.objectStore('local').put(v, k);
      tx.objectStore('meta').put(true, 'seeded');
    });
  }

  const ready = open().then(async (db) => {
    if (init) await start(db);
    return db;
  });

  const area = (name) => ({
    async get(keys) {
      const st = (await ready).transaction(name).objectStore(name);
      const out = {};
      if (keys == null) {
        const [k, v] = await Promise.all([req(st.getAllKeys()), req(st.getAll())]);
        k.forEach((key, i) => (out[key] = v[i]));
      } else {
        const list = [].concat(keys);
        const v = await Promise.all(list.map((key) => req(st.get(key))));
        list.forEach((key, i) => v[i] !== undefined && (out[key] = v[i]));
      }
      return out;
    },
    set: async (items) =>
      write(await ready, name, (tx) => {
        for (const [k, v] of Object.entries(items)) if (v !== undefined) tx.objectStore(name).put(JSON.parse(JSON.stringify(v)), k);
      }),
    remove: async (keys) =>
      write(await ready, name, (tx) => {
        for (const k of [].concat(keys)) tx.objectStore(name).delete(k);
      }),
  });

  for (const key of ['local', 'session']) Object.defineProperty(chrome.storage, key, { value: area(key), configurable: true });
}

if (INCOGNITO) useIncognitoStorage(typeof importScripts === 'function');
