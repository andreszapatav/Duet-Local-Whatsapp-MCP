const test = require('node:test');
const assert = require('node:assert/strict');
const { wppAction } = require('../src/wpp-runtime.cjs');

const EXPECTED_CHAT_KEYS = ['archived', 'id', 'isGroup', 'lastMessage', 'pinned', 'timestamp', 'title', 'unreadCount'];

function setupSyntheticWpp() {
  const chats = [
    {
      id: { _serialized: '90010000000001@lid' },
      name: 'Sofía Pérez',
      t: 1700000500,
      unreadCount: 0,
      contact: { id: { _serialized: '90010000000001@lid' }, name: 'Sofía Pérez', isMyContact: true }
    },
    {
      id: { _serialized: '5213355501234@c.us' },
      formattedTitle: '+52 1 33 5550 1234',
      t: 1700000400,
      unreadCount: 2,
      contact: {
        id: { _serialized: '5213355501234@c.us' },
        formattedName: '+52 1 33 5550 1234',
        pushname: 'Valeria',
        verifiedName: 'Norte Muebles',
        isMyContact: false,
        isBusiness: true
      }
    },
    {
      id: { _serialized: '491705550987@c.us' },
      formattedTitle: '+49 170 5550987',
      t: 1700000300,
      unreadCount: 0,
      contact: {
        id: { _serialized: '491705550987@c.us' },
        pushname: 'Lukas Müller',
        isMyContact: false
      }
    },
    {
      id: { _serialized: '90020000000002@lid' },
      formattedTitle: '+54 9 11 5550 4321',
      t: 1700000200,
      unreadCount: 0
    },
    {
      id: { _serialized: '5215555507777@c.us' },
      name: 'Taller Norte',
      t: 1700000600,
      unreadCount: 1,
      contact: { id: { _serialized: '5215555507777@c.us' }, name: 'Taller Norte', isMyContact: true }
    },
    {
      id: { _serialized: '5215555508888@c.us' },
      name: 'Norte',
      t: 1700000100,
      unreadCount: 0,
      contact: { id: { _serialized: '5215555508888@c.us' }, name: 'Norte', isMyContact: true }
    },
    {
      id: { _serialized: '200000000001@g.us' },
      name: 'Proyecto Casa Norte',
      isGroup: true,
      t: 1700000700,
      unreadCount: 0
    }
  ];

  const contacts = [
    { id: { _serialized: '5215555501122@c.us' }, name: 'Sofía Pérez', shortName: 'Sofía', isMyContact: true },
    { id: { _serialized: '5213355501234@c.us' }, pushname: 'Valeria', verifiedName: 'Norte Muebles', isBusiness: true },
    { id: { _serialized: '5491155504321@c.us' }, pushname: 'Martín', verifiedName: 'Estudio Sur', isBusiness: true }
  ];

  const bizProfiles = new Map([
    ['5213355501234@c.us', { description: 'Carpintería y mobiliario a medida', website: ['https://nortemuebles.example'] }]
  ]);

  const lidToPn = new Map([
    ['90010000000001@lid', { _serialized: '5215555501122@c.us' }]
  ]);

  globalThis.WPP = {
    isReady: true,
    on: () => {},
    conn: { isMainReady: () => true },
    chat: {
      list: async options => chats.filter(c => (!options?.onlyGroups || c.isGroup) && (!options?.onlyWithUnreadMessage || c.unreadCount > 0))
    },
    contact: {
      list: async () => contacts,
      getPnLidEntry: async target => {
        if (target === '90010000000001@lid') return { lid: { _serialized: target }, phoneNumber: { _serialized: '5215555501122@c.us' } };
        if (target === '90020000000002@lid') return { lid: { _serialized: target }, phoneNumber: { _serialized: '5491155504321@c.us' }, contact: { pushname: 'Martín', verifiedName: 'Estudio Sur' } };
        return {};
      }
    },
    whatsapp: {
      lidPnCache: {
        getPhoneNumber: wid => lidToPn.get(typeof wid === 'string' ? wid : wid?._serialized) || null,
        getCurrentLid: () => null
      },
      BusinessProfileStore: {
        get: wid => bizProfiles.get(typeof wid === 'string' ? wid : wid?._serialized) || null
      }
    }
  };
}

test.before(() => setupSyntheticWpp());
test.after(() => { delete globalThis.WPP; });

test('search_chats matches phone numbers regardless of formatting, spaces, country/mobile prefixes, or LID mapping', async () => {
  for (const query of ['3355501234', '+52 33 5550 1234', '+52 1 33 5550 1234', '5213355501234', '5550 1234', '(33) 5550-1234']) {
    const res = await wppAction('search_chats', { query });
    assert.equal(res.chats[0]?.id, '5213355501234@c.us', `expected query "${query}" to find synthetic MX unsaved chat`);
  }

  // Saved-name @lid chat matched by its mapped phone number (both local 10-digit and +52 form).
  for (const query of ['5555501122', '+52 55 5550 1122', '5215555501122']) {
    const res = await wppAction('search_chats', { query });
    assert.equal(res.chats[0]?.id, '90010000000001@lid', `expected query "${query}" to find LID chat via phone mapping`);
  }

  // German trunk 0 and 00 international prefix match, while a different country code does not.
  for (const query of ['0170 5550987', '0049 170 5550987', '+49 170 5550987']) {
    const res = await wppAction('search_chats', { query });
    assert.equal(res.chats[0]?.id, '491705550987@c.us', `expected query "${query}" to find DE chat`);
  }
  assert.equal((await wppAction('search_chats', { query: '+33 170 5550987' })).total, 0);

  // Argentina 549 <-> 54 resolved through getPnLidEntry when absent from lidPnCache.
  for (const query of ['1155504321', '+54 11 5550 4321', '+54 9 11 5550 4321']) {
    const res = await wppAction('search_chats', { query });
    assert.equal(res.chats[0]?.id, '90020000000002@lid', `expected query "${query}" to find AR LID chat`);
  }

  // Opaque LID digits are not treated as phone numbers unless matching the LID literally.
  assert.equal((await wppAction('search_chats', { query: '00000001' })).total, 0);
  assert.equal((await wppAction('search_chats', { query: '90010000000001@lid' })).chats[0]?.id, '90010000000001@lid');
});

test('search_chats matches push names, verified/business names, cached business profiles, accents, and multi-token queries', async () => {
  // Unsaved contact pushname and verified/business name
  assert.equal((await wppAction('search_chats', { query: 'Valeria' })).chats[0]?.id, '5213355501234@c.us');
  assert.equal((await wppAction('search_chats', { query: 'Muebles' })).chats[0]?.id, '5213355501234@c.us');
  assert.equal((await wppAction('search_chats', { query: 'Valeria Muebles' })).chats[0]?.id, '5213355501234@c.us');

  // Cached business profile description (diacritic-insensitive)
  assert.equal((await wppAction('search_chats', { query: 'carpinteria' })).chats[0]?.id, '5213355501234@c.us');

  // Accent/diacritic folding on saved and push names
  assert.equal((await wppAction('search_chats', { query: 'Sofia Perez' })).chats[0]?.id, '90010000000001@lid');
  assert.equal((await wppAction('search_chats', { query: 'Muller' })).chats[0]?.id, '491705550987@c.us');

  // Contact metadata resolved through getPnLidEntry / sibling @c.us contact
  assert.equal((await wppAction('search_chats', { query: 'Martin' })).chats[0]?.id, '90020000000002@lid');
  assert.equal((await wppAction('search_chats', { query: 'Estudio Sur' })).chats[0]?.id, '90020000000002@lid');
});

test('search_chats ranks exact, word-start, secondary name matches sensibly, preserves pagination, and leaks no extra fields', async () => {
  const full = await wppAction('search_chats', { query: 'Norte' });
  // Ranking: exact title ("Norte") > word-start title ("Proyecto Casa Norte" newer than "Taller Norte") > verifiedName prefix ("Norte Muebles").
  assert.deepEqual(full.chats.map(c => c.id), [
    '5215555508888@c.us',
    '200000000001@g.us',
    '5215555507777@c.us',
    '5213355501234@c.us'
  ]);
  assert.equal(full.total, 4);
  assert.equal(full.nextOffset, null);

  // Pagination slices ranked matches cleanly.
  const page1 = await wppAction('search_chats', { query: 'Norte', offset: 0, limit: 2 });
  assert.deepEqual(page1.chats.map(c => c.id), ['5215555508888@c.us', '200000000001@g.us']);
  assert.equal(page1.total, 4);
  assert.equal(page1.nextOffset, 2);

  const page2 = await wppAction('search_chats', { query: 'Norte', offset: 2, limit: 2 });
  assert.deepEqual(page2.chats.map(c => c.id), ['5215555507777@c.us', '5213355501234@c.us']);
  assert.equal(page2.total, 4);
  assert.equal(page2.nextOffset, null);

  // Return shape contains ONLY standard list_chats/chat_info fields — no phone/pushname/verifiedName/score leak.
  for (const c of full.chats) {
    assert.deepEqual(Object.keys(c).sort(), EXPECTED_CHAT_KEYS);
  }
});

test('search_chats handles copied phone numbers with bidi marks or Unicode dashes and runs self-contained when serialized', async () => {
  const res = await wppAction('search_chats', { query: '\u202A+52 33 5550\u20131234\u202C' });
  assert.equal(res.chats[0]?.id, '5213355501234@c.us');

  // Verify wppAction remains 100% self-contained when serialized via .toString() for executeJavaScript.
  const serialized = new Function('action', 'args', `return (${wppAction.toString()})(action, args);`);
  const evalRes = await serialized('search_chats', { query: 'Valeria' });
  assert.equal(evalRes.chats[0]?.id, '5213355501234@c.us');
});

test('list_chats remains unchanged and returns standard chat objects', async () => {
  const res = await wppAction('list_chats', { limit: 3 });
  assert.equal(res.chats.length, 3);
  assert.equal(res.total, 7);
  assert.equal(res.nextOffset, 3);
  for (const c of res.chats) assert.deepEqual(Object.keys(c).sort(), EXPECTED_CHAT_KEYS);
});
