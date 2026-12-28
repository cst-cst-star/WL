/** Notes are the Markdown files in one folder of a book's workspace. A page is called by its path in there, without the ending. */
const FOLDER = "notes/";
const NOTE = /^notes\/.*[^/]\.md$/i;

/** The way the workspace writes a name, whatever way it was asked for. */
const plain = (file: string) => file.replaceAll("\\", "/").replace(/^\.\//, "");

export const isNote = (file: string): boolean => NOTE.test(plain(file));
export const noteFile = (page: string): string => `${FOLDER}${page}.md`;
export const notePage = (file: string): string => plain(file).slice(FOLDER.length).replace(/\.md$/i, "");
