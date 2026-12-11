// Built-in templates for New. Pages are lists of blocks; databases come with their setup
// and a few example rows.
import { newId } from './store.js';

const id = () => newId().slice(0, 10);
const sid = () => newId().slice(0, 8);
const b = (type, text = '', extra = {}) => ({ id: id(), type, text, indent: 0, ...extra });
const today = () => new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const iso = (days = 0) => { const d = new Date(Date.now() + days * 86400000); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

export const STARTERS = [
  {
    id: 'welcome', title: 'Getting started', icon: '🐾', hint: 'A tour of Dogear',
    blocks: () => [
      b('p', 'Dogear keeps your notes as <b>pages inside pages</b>. Everything on a page is a block: text, headings, lists, to-dos, tables, pictures and more.'),
      b('h2', 'Writing'),
      b('todo', "Type <code>/</code> on an empty line to pick a block type"),
      b('todo', 'Start a line with <code>#</code>, <code>-</code>, <code>1.</code>, <code>[]</code> or <code>&gt;</code> and a space for a heading, list, to-do or toggle'),
      b('todo', 'Select text for bold, italic, links and colours, or use <code>Ctrl+B</code>, <code>Ctrl+I</code> and <code>Ctrl+K</code>'),
      b('todo', 'Type <code>[[</code> to link to another page. The other page lists this one under "Linked from"'),
      b('todo', 'Drag the ⋮⋮ handle to move a block, or click it for more'),
      b('toggle', 'Toggles hide what is indented under them', { collapsed: true }),
      b('p', 'Press <code>Tab</code> to indent a block under the one above.', { indent: 1 }),
      b('h2', 'Finding things'),
      b('ul', '<code>Ctrl+K</code> searches titles at once, and the text inside every page as you keep typing'),
      b('ul', 'Star a page to keep it under Favourites in the sidebar'),
      b('ul', 'Every page keeps earlier versions: ••• › Page history'),
      b('callout', 'Dogear works offline. Changes made with no signal sync when you are back online.', { emoji: '📶' }),
    ],
  },
  {
    id: 'meeting', title: 'Meeting notes', icon: '🗓️', hint: 'Agenda, notes, actions',
    blocks: () => [
      b('callout', `<b>When:</b> ${today()}<br><b>Who:</b> `, { emoji: '👥' }),
      b('h2', 'Agenda'), b('ol', ''),
      b('h2', 'Notes'), b('ul', ''),
      b('h2', 'Decisions'), b('ul', ''),
      b('h2', 'Actions'), b('todo', ''),
    ],
  },
  {
    id: 'daily', title: 'Daily note', icon: '☀️', hint: "Today's plan and notes",
    blocks: () => [
      b('h2', today()),
      b('h3', 'Top three'), b('todo', ''), b('todo', ''), b('todo', ''),
      b('h3', 'Notes'), b('p', ''),
      b('h3', 'Grateful for'), b('ul', ''),
    ],
  },
  {
    id: 'project', title: 'Project brief', icon: '🎯', hint: 'Goal, scope, plan',
    blocks: () => [
      b('callout', 'One sentence on what this project changes, and for whom.', { emoji: '🎯' }),
      b('h2', 'Goal'), b('p', ''),
      b('h2', 'In scope'), b('ul', ''),
      b('h2', 'Out of scope'), b('ul', ''),
      b('h2', 'Milestones'),
      b('table', '', { header: true, rows: [['Milestone', 'Date', 'Owner'], ['', '', ''], ['', '', '']] }),
      b('h2', 'Risks'), b('ul', ''),
      b('h2', 'Links'), b('ul', ''),
    ],
  },
  {
    id: 'shopping', title: 'Shopping list', icon: '🛒', hint: 'Share it so others can add and tick items',
    blocks: () => [
      b('h2', 'Fruit and veg'), b('todo', 'Bananas'), b('todo', 'Tomatoes'),
      b('h2', 'Fridge'), b('todo', 'Milk'), b('todo', 'Eggs'),
      b('h2', 'Pantry'), b('todo', 'Bread'),
    ],
  },
  {
    id: 'trip', title: 'Trip plan', icon: '✈️', hint: 'Bookings, days, packing',
    blocks: () => [
      b('h2', 'Bookings'),
      b('table', '', { header: true, rows: [['What', 'When', 'Reference'], ['Flight out', '', ''], ['Stay', '', ''], ['Flight back', '', '']] }),
      b('h2', 'Days'), b('toggle', 'Day 1'), b('p', '', { indent: 1 }), b('toggle', 'Day 2'), b('p', '', { indent: 1 }),
      b('h2', 'Packing'), b('todo', 'Passport'), b('todo', 'Chargers'), b('todo', 'Adapters'),
    ],
  },
  {
    id: 'tasks', kind: 'db', title: 'Tasks', icon: '✅', hint: 'A board of to-dos with due dates',
    schema() {
      const st = { id: sid(), name: 'Status', type: 'status', options: [{ id: sid(), name: 'To do', color: 'gray' }, { id: sid(), name: 'Doing', color: 'blue' }, { id: sid(), name: 'Done', color: 'green' }] };
      const pr = { id: sid(), name: 'Priority', type: 'select', options: [{ id: sid(), name: 'High', color: 'red' }, { id: sid(), name: 'Medium', color: 'yellow' }, { id: sid(), name: 'Low', color: 'gray' }] };
      const due = { id: sid(), name: 'Due', type: 'date' };
      const tags = { id: sid(), name: 'Tags', type: 'multi', options: [{ id: sid(), name: 'Home', color: 'green' }, { id: sid(), name: 'Work', color: 'blue' }] };
      return {
        props: [st, pr, due, tags],
        views: [
          { id: sid(), name: 'Board', type: 'board', group: st.id, filters: [], sorts: [], hidden: [] },
          { id: sid(), name: 'All tasks', type: 'table', filters: [], sorts: [{ prop: due.id, dir: 'asc' }], hidden: [] },
          { id: sid(), name: 'Calendar', type: 'calendar', date: due.id, filters: [], sorts: [], hidden: [] },
        ],
      };
    },
    rows(schema) {
      const [st, pr, due, tags] = schema.props;
      return [
        { title: 'Try the board: drag me to Doing', props: { [st.id]: st.options[0].id, [pr.id]: pr.options[1].id, [due.id]: iso(1) } },
        { title: 'Open a task to add notes to it', props: { [st.id]: st.options[0].id, [pr.id]: pr.options[2].id, [tags.id]: [tags.options[0].id] } },
        { title: 'Make a database with /database', props: { [st.id]: st.options[2].id, [due.id]: iso(0) } },
      ];
    },
  },
  {
    id: 'journal', kind: 'db', title: 'Journal', icon: '📔', hint: 'One entry a day, with mood',
    schema() {
      const date = { id: sid(), name: 'Date', type: 'date' };
      const mood = { id: sid(), name: 'Mood', type: 'select', options: [{ id: sid(), name: 'Great', color: 'green' }, { id: sid(), name: 'Okay', color: 'yellow' }, { id: sid(), name: 'Rough', color: 'red' }] };
      return { props: [date, mood], views: [{ id: sid(), name: 'Entries', type: 'list', filters: [], sorts: [{ prop: date.id, dir: 'desc' }], hidden: [] }, { id: sid(), name: 'Calendar', type: 'calendar', date: date.id, filters: [], sorts: [], hidden: [] }] };
    },
    rows(schema) { return [{ title: today(), props: { [schema.props[0].id]: iso(0) } }]; },
  },
  {
    id: 'reading', kind: 'db', title: 'Reading list', icon: '📚', hint: 'Books and articles',
    schema() {
      const st = { id: sid(), name: 'Status', type: 'status', options: [{ id: sid(), name: 'Want to read', color: 'gray' }, { id: sid(), name: 'Reading', color: 'blue' }, { id: sid(), name: 'Finished', color: 'green' }] };
      return {
        props: [st, { id: sid(), name: 'Author', type: 'text' }, { id: sid(), name: 'Link', type: 'url' }, { id: sid(), name: 'Rating', type: 'number' }],
        views: [{ id: sid(), name: 'Gallery', type: 'gallery', filters: [], sorts: [], hidden: [] }, { id: sid(), name: 'Table', type: 'table', filters: [], sorts: [], hidden: [] }],
      };
    },
  },
];

export function starterBlocks(s) { return s.blocks ? s.blocks() : []; }
