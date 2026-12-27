import { useCallback, useEffect, useState } from "react";
import type { AuthStatus, ModelInfo } from "../shared/contracts.ts";
import { messageOf, type Api } from "./api.ts";

/** Signing in to the model service and choosing a model. */
export function Settings({ api, pollMs = 2000 }: { api: Api; pollMs?: number }) {
  const [auth, setAuth] = useState<AuthStatus | null>(null);
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [url, setUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try { setAuth(await api.auth()); } catch (error) { setProblem(messageOf(error)); }
  }, [api]);
  useEffect(() => { void Promise.resolve().then(refresh); }, [refresh]);

  // The rest of the sign-in happens on another page, so its end is only seen by asking.
  const waiting = auth?.signingIn ?? false;
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => void refresh(), pollMs);
    return () => clearInterval(timer);
  }, [waiting, refresh, pollMs]);

  const usable = (auth?.connected ?? false) && !waiting;
  useEffect(() => {
    if (!usable) return;
    let shown = true;
    // Reading the list can also change which model is used by default, so the status is asked for again.
    api.models().then((found) => { if (shown) { setModels(found); setProblem(null); void refresh(); } }, (error: unknown) => { if (shown) setProblem(messageOf(error)); });
    return () => { shown = false; };
  }, [api, usable, refresh]);

  const act = async (work: () => Promise<void>) => {
    setBusy(true);
    setProblem(null);
    try { await work(); } catch (error) { setProblem(messageOf(error)); }
    await refresh();
    setBusy(false);
  };
  const signIn = () => act(async () => {
    const page = await api.login();
    setUrl(page.url);
    window.open(page.url, "_blank", "noopener");
  });

  const message = problem ?? auth?.problem ?? null;
  const onPlan = auth?.provider === "openai";
  return (
    <section className="settings" aria-labelledby="ai">
      <h2 id="ai">AI 连接</h2>
      {auth && !onPlan && <p>{auth.connected ? `正在使用 ${auth.provider}，key 来自环境变量。` : `没有找到 ${auth.provider} 的 key。请设置它的环境变量，再重新启动 WL。`}</p>}
      {auth && onPlan && waiting && (
        <p>等你在浏览器里完成登录。{url && <>页面没有出现的话，<a href={url} target="_blank" rel="noopener noreferrer">打开登录页</a></>}</p>
      )}
      {auth && onPlan && !waiting && (
        <div className="row">
          {auth.connected && <span>已登录 ChatGPT</span>}
          {(!auth.connected || message) && (
            <button type="button" className="primary" disabled={busy} onClick={() => void signIn()}>{auth.connected ? "重新登录" : "登录 ChatGPT"}</button>
          )}
          {auth.connected && <button type="button" className="quiet" disabled={busy} onClick={() => void act(async () => { await api.logout(); setModels([]); })}>退出登录</button>}
        </div>
      )}
      {auth && onPlan && !auth.connected && !waiting && <p className="hint">用你的 ChatGPT 套餐，不需要 key。提问时，你的设定、问题、选中的内容，以及 AI 翻到的教材会发给 OpenAI。</p>}
      {auth && usable && models.length > 0 && (
        <label className="row">模型
          <select value={auth.model ?? ""} disabled={busy} onChange={(event) => {
            const id = event.target.value;
            void act(async () => { await api.selectModel(id); });
          }}>
            {!models.some((model) => model.id === auth.model) && <option value={auth.model ?? ""} disabled>{auth.model ?? "请选择"}</option>}
            {models.map((model) => <option key={model.id} value={model.id}>{model.name}</option>)}
          </select>
        </label>
      )}
      {message && <p role="alert" className="problem">{message}</p>}
    </section>
  );
}
