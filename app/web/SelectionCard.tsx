import type { SelectionInput } from "../shared/contracts.ts";

/** Shows what the AI will be given, so a wrong or badly parsed selection is noticed before asking. */
export function SelectionCard({ selection, onClear }: { selection: SelectionInput; onClear: () => void }) {
  return (
    <figure className="selection">
      <figcaption>选中了第 {selection.page} 页的内容 <button type="button" className="quiet" onClick={onClear}>取消选中</button></figcaption>
      {selection.image && <img src={selection.image} alt="选中部分的截图" />}
      {selection.text && <pre>{selection.text}</pre>}
      {!selection.text && selection.image && <p className="hint">这里没有可用的文字，提问时会发送截图。</p>}
    </figure>
  );
}
