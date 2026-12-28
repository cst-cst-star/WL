import type { SelectionInput } from "../shared/contracts.ts";

/** Shows what the AI will be given, so a wrong or badly parsed selection is noticed before asking. */
export function SelectionCard({ selection, onClear, onRecord }: { selection: SelectionInput; onClear: () => void; onRecord: () => void }) {
  return (
    <figure className="selection">
      <figcaption>选中了第 {selection.page} 页的内容 <button type="button" className="quiet" disabled={!selection.text.trim()} onClick={onRecord}>记到笔记</button> <button type="button" className="quiet" onClick={onClear}>取消选中</button></figcaption>
      {selection.image && <img src={selection.image} alt="选中部分的截图" />}
      {selection.text && <pre>{selection.text}</pre>}
      {!selection.text.trim() && <p className="hint">这里没有识别出文字，不能记到笔记{selection.image && "；提问时会发送截图"}。</p>}
    </figure>
  );
}

/** Words marked in an answer. */
export function QuoteCard({ quote, onClear, onRecord }: { quote: string; onClear: () => void; onRecord: () => void }) {
  return (
    <figure className="selection">
      <figcaption>选中了讲解里的一段 <button type="button" className="quiet" onClick={onRecord}>记到笔记</button> <button type="button" className="quiet" onClick={onClear}>取消选中</button></figcaption>
      <blockquote>{quote}</blockquote>
    </figure>
  );
}
