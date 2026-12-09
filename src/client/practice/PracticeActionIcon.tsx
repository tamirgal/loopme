const paths = {
  edit: 'm14 5 5 5M4 20l5-1L20 8a2 2 0 0 0-5-5L4 14z',
  up: 'M12 19V5m-6 6 6-6 6 6',
  down: 'M12 5v14m-6-6 6 6 6-6',
  remove: 'M5 12h14',
  trash: 'M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7',
  add: 'M3 5h15M3 11h9M3 17h7m8-6v10m-5-5h10',
  youtube: 'M21 7c-.3-1.3-1-2-2.3-2.2C17 4.5 14.5 4.5 12 4.5s-5 0-6.7.3C4 5 3.3 5.7 3 7c-.5 2.4-.5 7.6 0 10 .3 1.3 1 2 2.3 2.2 1.7.3 4.2.3 6.7.3s5 0 6.7-.3C20 19 20.7 18.3 21 17c.5-2.4.5-7.6 0-10zM10 9l5 3-5 3z',
};

export function PracticeActionIcon({ name }: { name: keyof typeof paths }) {
  return <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={paths[name]} />
  </svg>;
}
