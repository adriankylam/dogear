// A local Dogear with sample content, as an invited person (not the owner) would see it. Used
// for the App Store screenshots (.github/workflows/screenshots.yml) and to try the reviewer's
// view. Prints the iPhone link code on its last line.
//   node --import ./tests/cf-shim.mjs .github/demo.mjs     -> http://localhost:8787
// No outside network; nothing here is real data.
import { makeEnv, serve } from './serve.mjs';
import { fakeCollar } from '../tests/fake-collar.js';

const env = { ...makeEnv(), COLLAR: fakeCollar() };
const server = await serve(env, Number(process.env.PORT || 8787));
const base = `http://localhost:${server.address().port}`;

async function call(method, path, body, token) {
  const headers = token
    ? { authorization: `Bearer ${token}`, 'content-type': 'application/json' }
    : { origin: base, 'x-dogear': '1', 'content-type': 'application/json' };
  const r = await fetch(base + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${JSON.stringify(data)}`);
  return data;
}

// The owner makes a shared space and invites the demo person, then makes their link code.
await call('POST', '/api/v1/spaces', { id: 'sp-home00001', name: 'Home', icon: '🏡' });
await call('POST', '/api/v1/spaces/sp-home00001/members', { email: 'sam@example.com', name: 'Sam', role: 'editor' });
const { userId } = (await call('GET', '/api/v1/spaces/sp-home00001/members')).members[0];
const { pair } = await call('POST', `/api/v1/spaces/sp-home00001/members/${userId}/device`, { name: 'iPhone' });
const token = new URL(pair.replace('dogear://', 'http://x/')).searchParams.get('token');
const app = (method, path, body) => call(method, path.replace('/api/v1/', '/api/app/v1/'), body, token);

let n = 0;
const id = (p) => `${p}${String(++n).padStart(8, '0')}`;
const b = (type, text = '', extra = {}) => ({ id: id('b'), type, text, indent: 0, ...extra });
const day = (d = 0) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Melbourne' }).format(new Date(Date.now() + d * 86400e3));

// Notes: a few pages in Sam's private space and in the shared Home space.
const trip = id('pg');
await app('POST', '/api/v1/pages/batch', { pages: [
  { id: trip, title: 'Tasmania road trip', icon: '🚗', pos: 'a', content: [
    b('callout', '<b>When:</b> 3 to 10 February<br><b>Who:</b> Sam, Alex and the dog', { emoji: '🧭' }),
    b('h2', 'Route'),
    b('ol', 'Ferry to Devonport, overnight'),
    b('ol', 'Cradle Mountain: Dove Lake circuit'),
    b('ol', 'Strahan and the Gordon River'),
    b('ol', 'Hobart: Salamanca market on Saturday'),
    b('h2', 'Packing'),
    b('todo', 'Rain jackets', { checked: true }),
    b('todo', 'Walking boots', { checked: true }),
    b('todo', 'Dog bed and lead'),
    b('todo', 'Ferry booking printout'),
    b('h2', 'Budget'),
    b('table', '', { header: true, rows: [['Item', 'Cost'], ['Ferry (car + cabin)', '$640'], ['Cabins, 6 nights', '$1,150'], ['Fuel', '$220']] }),
  ] },
  { id: id('pg'), title: 'Reading notes', icon: '📚', pos: 'b', content: [
    b('p', 'Short notes on what I read this year, with the lines worth keeping.'),
    b('h2', 'Favourites'),
    b('ul', 'A long walk is the best desk'),
    b('ul', 'Write the question down before looking for the answer'),
  ] },
  { id: id('pg'), title: 'Ideas', icon: '💡', pos: 'c', content: [b('ul', 'Herb garden on the balcony'), b('ul', 'Learn to make sourdough'), b('ul', 'Photo book of the trip')] },
  { id: id('pg'), title: 'House', icon: '🏡', pos: 'd', space_id: 'sp-home00001', content: [
    b('h2', 'Bins'), b('p', 'Rubbish every Tuesday, recycling every second Tuesday.'),
    b('h2', 'Wi-Fi'), b('p', 'Network: Kitchen-5G'),
    b('h2', 'Handy numbers'), b('ul', 'Plumber: Jo, 0400 000 000'),
  ] },
  { id: id('pg'), title: 'Recipes to try', icon: '🍲', pos: 'e', space_id: 'sp-home00001', content: [b('todo', 'Lemon chicken traybake'), b('todo', 'Pumpkin soup')] },
] });

// Tasks: a few collections, some due today, one overdue, some upcoming.
const work = id('pj');
const home = id('pj');
const garden = id('pj');
await app('POST', '/api/v1/tasks/batch', {
  projects: [
    { id: work, name: 'Work', pos: 'a', color: 'blue', icon: '💼' },
    { id: home, name: 'Home', pos: 'b', color: 'green', icon: '🏡' },
    { id: garden, name: 'Garden', pos: 'a', parent_id: home, color: 'green', icon: '🌱' },
  ],
  tasks: [
    { id: id('tk'), title: 'Send the quarterly report', project_id: work, due: day(0), time: '10:00', priority: 1, pos: 'a', labels: ['writing'] },
    { id: id('tk'), title: 'Book the dentist', due: day(-1), priority: 2, pos: 'b' },
    { id: id('tk'), title: 'Call Mum about Sunday lunch', due: day(0), time: '17:30', pos: 'c' },
    { id: id('tk'), title: 'Water the tomatoes', project_id: garden, due: day(0), repeat: 'every day', pos: 'd' },
    { id: id('tk'), title: 'Renew car registration', project_id: home, due: day(2), priority: 2, pos: 'e', deadline: day(5) },
    { id: id('tk'), title: 'Plan team offsite agenda', project_id: work, due: day(3), pos: 'f', duration: 45 },
    { id: id('tk'), title: 'Pick up the dry cleaning', due: day(1), pos: 'g' },
    { id: id('tk'), title: 'Read chapter 4', pos: 'h' },
    { id: id('tk'), title: 'Back up the photo library', project_id: home, pos: 'i' },
  ],
});

console.log(`Dogear demo on ${base}`);
console.log(pair);
