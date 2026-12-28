/** For notes that go to no folder. */
export const NO_LINKS = { rename: (_book: string, _from: string, _to: string, move: () => () => void) => { move(); }, remove: (_book: string, _page: string, work: () => () => void) => { work(); } };
