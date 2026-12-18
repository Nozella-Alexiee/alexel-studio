import { ExternalLink, FolderGit2, GitPullRequest, KeyRound, LogIn, LogOut, Plus, RefreshCw, Sparkles, CircleDot } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import * as A from "../app/actions";
import { IconButton } from "../components/ui";
import { tl } from "../i18n";
import { api, errMsg, on, openExternal, pickFolder } from "../lib/ipc";
import { setTabDraft, useAgentSessions } from "../claude/claude";
import { confirmDialog, setLayout, toast, useStore } from "../state/store";

type GhTab = "prs" | "issues" | "repos";

export default function GitHubPanel({ onOpenPrReview }: { onOpenPrReview?: (num: number, title: string, diffText: string) => void }) {
  const root = useStore((s) => s.root);
  const [status, setStatus] = useState<{
    authenticated: boolean;
    method: "gh" | "token" | null;
    ghInstalled: boolean;
    user: { login: string; name: string | null; avatarUrl: string | null; htmlUrl: string } | null;
    repo: { nameWithOwner: string; url: string; defaultBranch: string } | null;
  } | null>(null);
  const [tab, setTab] = useState<GhTab>("prs");
  const [prs, setPrs] = useState<{ number: number; title: string; state: string; author: string; headRefName: string; baseRefName: string; url: string }[]>([]);
  const [issues, setIssues] = useState<{ number: number; title: string; state: string; author: string; url: string; labels: string[] }[]>([]);
  const [repos, setRepos] = useState<{ nameWithOwner: string; description: string | null; isPrivate: boolean; url: string; defaultBranch: string }[]>([]);
  const [repoQuery, setRepoQuery] = useState("");
  const [patInput, setPatInput] = useState("");
  const [showPat, setShowPat] = useState(false);
  const [deviceCode, setDeviceCode] = useState<{ userCode: string; verificationUri: string } | null>(null);
  const [showCreatePr, setShowCreatePr] = useState(false);
  const [prTitle, setPrTitle] = useState("");
  const [prBody, setPrBody] = useState("");
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [prErr, setPrErr] = useState<string | null>(null);
  const [issueErr, setIssueErr] = useState<string | null>(null);
  const [repoErr, setRepoErr] = useState<string | null>(null);
  const aliveRef = useRef(true);
  const cancelRef = useRef(false);
  const refreshSeq = useRef(0);
  const repoSeq = useRef(0);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  const refresh = useCallback(async () => {
    const seq = ++refreshSeq.current;
    setLoading(true);
    setPrErr(null);
    setIssueErr(null);
    try {
      const st = await api.ghStatus(root);
      if (!aliveRef.current || refreshSeq.current !== seq) return;
      setStatus(st);
      if (root && st.repo) {
        const [pRes, iRes] = await Promise.allSettled([
          api.ghPrList(root, "open"),
          api.ghIssueList(root, "open"),
        ]);
        if (!aliveRef.current || refreshSeq.current !== seq) return;
        if (pRes.status === "fulfilled") {
          setPrs(pRes.value);
          setPrErr(null);
        } else {
          setPrs([]);
          setPrErr(errMsg(pRes.reason));
        }
        if (iRes.status === "fulfilled") {
          setIssues(iRes.value);
          setIssueErr(null);
        } else {
          setIssues([]);
          setIssueErr(errMsg(iRes.reason));
        }
      } else {
        setPrs([]);
        setIssues([]);
      }
    } catch (e) {
      if (aliveRef.current && refreshSeq.current === seq) {
        toast(errMsg(e), "error");
      }
    } finally {
      if (aliveRef.current && refreshSeq.current === seq) {
        setLoading(false);
      }
    }
  }, [root]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    const onAuth = () => void refresh();
    window.addEventListener("alexel:gh-auth", onAuth);
    return () => window.removeEventListener("alexel:gh-auth", onAuth);
  }, [refresh]);

  useEffect(() => {
    if (!status?.authenticated) {
      setRepos([]);
      setRepoErr(null);
      return;
    }
    let alive = true;
    const seq = ++repoSeq.current;
    const timer = setTimeout(() => {
      void api
        .ghReposList(repoQuery)
        .then((list) => {
          if (!alive || !aliveRef.current || repoSeq.current !== seq) return;
          setRepos(list);
          setRepoErr(null);
        })
        .catch((e) => {
          if (!alive || !aliveRef.current || repoSeq.current !== seq) return;
          setRepos([]);
          setRepoErr(errMsg(e));
        });
    }, 300);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [status?.authenticated, repoQuery]);

  useEffect(() => {
    const u = on<{ userCode: string; verificationUri: string }>("github-auth-code", (p) => {
      setDeviceCode(p);
    });
    return () => {
      void u.then((fn) => fn());
    };
  }, []);

  const cancelLogin = async () => {
    cancelRef.current = true;
    try {
      await api.ghLoginCancel();
    } catch {
      /* abaikan */
    }
    if (!aliveRef.current) return;
    setDeviceCode(null);
    setBusy(false);
  };

  const loginWeb = async () => {
    if (busy) return;
    cancelRef.current = false;
    setBusy(true);
    try {
      const st = await api.ghLoginWeb();
      if (!aliveRef.current) return;
      setDeviceCode(null);
      setStatus(st);
      toast(tl("Berhasil masuk ke GitHub sebagai @{user}", { user: st.user?.login ?? "" }), "success");
      window.dispatchEvent(new Event("alexel:gh-auth"));
      await refresh();
    } catch (e) {
      if (!aliveRef.current) return;
      setDeviceCode(null);
      if (cancelRef.current) return;
      toast(errMsg(e), "error");
      setShowPat(true);
    } finally {
      cancelRef.current = false;
      if (aliveRef.current) setBusy(false);
    }
  };

  const loginPat = async () => {
    if (busy || !patInput.trim()) return;
    setBusy(true);
    try {
      const st = await api.ghLoginToken(patInput.trim());
      if (!aliveRef.current) return;
      setPatInput("");
      setShowPat(false);
      setStatus(st);
      toast(tl("Berhasil masuk ke GitHub sebagai @{user}", { user: st.user?.login ?? "" }), "success");
      window.dispatchEvent(new Event("alexel:gh-auth"));
      await refresh();
    } catch (e) {
      if (aliveRef.current) toast(errMsg(e), "error");
    } finally {
      if (aliveRef.current) setBusy(false);
    }
  };

  const logout = async () => {
    if (busy) return;
    const ok = await confirmDialog(
      tl("Keluar dari akun GitHub?"),
      tl("Token GitHub di OS Keychain dan sesi gh CLI akan dihapus."),
      tl("Keluar"),
      true
    );
    if (!ok) return;
    setBusy(true);
    try {
      const st = await api.ghLogout();
      if (!aliveRef.current) return;
      setStatus(st);
      setRepos([]);
      window.dispatchEvent(new Event("alexel:gh-auth"));
      toast(tl("Berhasil keluar dari akun GitHub."), "info");
    } catch (e) {
      if (aliveRef.current) toast(errMsg(e), "error");
    } finally {
      if (aliveRef.current) setBusy(false);
    }
  };

  const cloneRepo = async (slug: string) => {
    const parent = await pickFolder();
    if (!parent) return;
    try {
      const res = await api.ghCloneRepo(slug, parent);
      toast(tl("Berhasil clone ke {path}", { path: res.path }), "success");
      await A.openProject(res.path);
    } catch (e) {
      toast(errMsg(e), "error");
    }
  };

  const createPr = async () => {
    if (busy || !root || !prTitle.trim()) return;
    setBusy(true);
    try {
      const res = await api.ghPrCreate(root, { title: prTitle.trim(), body: prBody.trim() });
      if (!aliveRef.current) return;
      setShowCreatePr(false);
      setPrTitle("");
      setPrBody("");
      toast(tl("Pull Request dibuat: {url}", { url: res.url }), "success");
      await refresh();
    } catch (e) {
      if (aliveRef.current) toast(errMsg(e), "error");
    } finally {
      if (aliveRef.current) setBusy(false);
    }
  };

  const sendToAi = (mention: string) => {
    const key = useAgentSessions.getState().activeTabKey;
    setTabDraft(key, { draftText: tl("Tolong tinjau dan bantu kerjakan {mention}", { mention }) });
    setLayout({ right: true, rightView: "claude" });
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8, padding: 8 }}>
      <div className="gh-account-card">
        <div className="gh-account-row">
          {status?.authenticated && status.user ? (
            <>
              {status.user.avatarUrl && (
                <img src={status.user.avatarUrl} alt={status.user.login} width={22} height={22} style={{ borderRadius: "50%" }} />
              )}
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontWeight: 600, fontSize: 12 }}>@{status.user.login}</div>
                <div className="hint" style={{ fontSize: 11 }}>{status.method === "gh" ? "GitHub CLI" : "OS Keychain PAT"}</div>
              </div>
              <IconButton label={tl("Muat ulang GitHub")} onClick={() => void refresh()}>
                <RefreshCw size={12} />
              </IconButton>
              <IconButton label={tl("Keluar dari GitHub")} onClick={() => void logout()}>
                <LogOut size={12} />
              </IconButton>
            </>
          ) : (
            <div className="gh-login-stack">
              <div className="gh-login-label">{tl("Belum masuk ke akun GitHub")}</div>
              <div className="gh-login-actions">
                <button type="button" className="btn btn-xs btn-claude" disabled={busy} onClick={() => void loginWeb()}>
                  <LogIn size={11} aria-hidden /> {busy ? tl("Menunggu otorisasi…") : tl("Masuk via Browser")}
                </button>
                {busy && (
                  <button type="button" className="btn btn-xs" onClick={() => void cancelLogin()}>
                    {tl("Batal")}
                  </button>
                )}
                <IconButton label={tl("Masuk dengan Personal Access Token")} onClick={() => setShowPat((v) => !v)}>
                  <KeyRound size={12} />
                </IconButton>
              </div>
            </div>
          )}
        </div>

        {deviceCode && (
          <div className="gh-device-code">
            <div>
              {tl("Masukkan kode di browser")}: <strong className="mono">{deviceCode.userCode}</strong>{" "}
              <button
                type="button"
                className="btn btn-xs"
                onClick={() =>
                  void navigator.clipboard
                    ?.writeText(deviceCode.userCode)
                    .then(() => toast(tl("Disalin"), "success"))
                    .catch(() => toast(tl("Tidak bisa menyalin ke clipboard."), "error"))
                }
              >
                {tl("Salin")}
              </button>
            </div>
            {deviceCode.verificationUri && (
              <div className="hint" style={{ fontSize: 11, marginTop: 4 }}>
                <button type="button" className="link" onClick={() => void openExternal(deviceCode.verificationUri)}>
                  {deviceCode.verificationUri}
                </button>
              </div>
            )}
          </div>
        )}

        {showPat && !status?.authenticated && (
          <form
            style={{ display: "flex", gap: 4 }}
            onSubmit={(e) => {
              e.preventDefault();
              void loginPat();
            }}
          >
            <input
              type="password"
              className="input"
              aria-label={tl("GitHub Personal Access Token")}
              placeholder="ghp_... / github_pat_..."
              value={patInput}
              disabled={busy}
              onChange={(e) => setPatInput(e.target.value)}
            />
            <button type="submit" className="btn btn-xs btn-claude" disabled={busy || !patInput.trim()}>
              {tl("Simpan")}
            </button>
          </form>
        )}
      </div>

      <div style={{ display: "flex", gap: 4 }}>
        <button type="button" className={`chip ${tab === "prs" ? "is-on" : ""}`} onClick={() => setTab("prs")}>
          <GitPullRequest size={11} aria-hidden /> PR ({prs.length})
        </button>
        <button type="button" className={`chip ${tab === "issues" ? "is-on" : ""}`} onClick={() => setTab("issues")}>
          <CircleDot size={11} aria-hidden /> Issues ({issues.length})
        </button>
        <button type="button" className={`chip ${tab === "repos" ? "is-on" : ""}`} onClick={() => setTab("repos")}>
          <FolderGit2 size={11} aria-hidden /> Repos ({repos.length})
        </button>
      </div>

      {loading && <div className="hint" style={{ fontSize: 11 }}>{tl("Memuat…")}</div>}

      {tab === "prs" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          {status?.authenticated && status.repo && (
            <button type="button" className="btn btn-xs" onClick={() => setShowCreatePr((v) => !v)}>
              <Plus size={11} aria-hidden /> {tl("Buat Pull Request")}
            </button>
          )}
          {showCreatePr && status?.authenticated && status.repo && (
            <form
              style={{ display: "grid", gap: 4 }}
              onSubmit={(e) => {
                e.preventDefault();
                void createPr();
              }}
            >
              <input className="input" aria-label={tl("Judul PR")} placeholder={tl("Judul PR…")} value={prTitle} disabled={busy} onChange={(e) => setPrTitle(e.target.value)} />
              <textarea className="input" rows={2} aria-label={tl("Deskripsi PR")} placeholder={tl("Deskripsi singkat…")} value={prBody} disabled={busy} onChange={(e) => setPrBody(e.target.value)} />
              <button type="submit" className="btn btn-xs btn-claude" disabled={busy || !prTitle.trim()}>{tl("Kirim PR")}</button>
            </form>
          )}
          {prErr && <div className="hint small tone-danger-fg">{prErr}</div>}
          {!loading && !prErr && prs.length === 0 && (
            <div className="hint small">
              {status?.repo ? tl("Belum ada Pull Request terbuka.") : tl("Buka repositori GitHub untuk melihat Pull Request.")}
            </div>
          )}
          {prs.map((p) => (
            <div key={p.number} style={{ border: "1px solid var(--border)", borderRadius: 5, padding: 6, fontSize: 12 }}>
              <div style={{ fontWeight: 600 }}>#{p.number} {p.title}</div>
              <div className="hint" style={{ fontSize: 11 }}>{p.headRefName} → {p.baseRefName} · @{p.author}</div>
              <div style={{ display: "flex", gap: 4, marginTop: 4 }}>
                {onOpenPrReview && root && (
                  <button
                    type="button"
                    className="btn btn-xs"
                    onClick={() => void api.ghPrDiff(root, p.number).then((d) => onOpenPrReview(p.number, p.title, d)).catch((e) => toast(errMsg(e), "error"))}
                  >
                    {tl("Review")}
                  </button>
                )}
                <button type="button" className="btn btn-xs" onClick={() => sendToAi(`@pr#${p.number}`)}>
                  <Sparkles size={10} aria-hidden /> AI
                </button>
                <IconButton label={tl("Buka di browser")} onClick={() => void openExternal(p.url)}>
                  <ExternalLink size={11} />
                </IconButton>
              </div>
            </div>
          ))}
        </div>
      )}

      {tab === "issues" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          {issueErr && <div className="hint small tone-danger-fg">{issueErr}</div>}
          {!loading && !issueErr && issues.length === 0 && (
            <div className="hint small">
              {status?.repo ? tl("Belum ada Issue terbuka.") : tl("Buka repositori GitHub untuk melihat Issues.")}
            </div>
          )}
          {issues.map((i) => (
            <div key={i.number} style={{ border: "1px solid var(--border)", borderRadius: 5, padding: 6, fontSize: 12 }}>
              <div style={{ fontWeight: 600 }}>#{i.number} {i.title}</div>
              <div className="hint" style={{ fontSize: 11 }}>@{i.author}{i.labels.length ? ` · ${i.labels.join(", ")}` : ""}</div>
              <div style={{ display: "flex", gap: 4, marginTop: 4 }}>
                <button type="button" className="btn btn-xs" onClick={() => sendToAi(`@issue#${i.number}`)}>
                  <Sparkles size={10} aria-hidden /> AI
                </button>
                <IconButton label={tl("Buka di browser")} onClick={() => void openExternal(i.url)}>
                  <ExternalLink size={11} />
                </IconButton>
              </div>
            </div>
          ))}
        </div>
      )}

      {tab === "repos" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <input
            className="input"
            aria-label={tl("Cari repositori GitHub")}
            placeholder={tl("Filter repositori…")}
            value={repoQuery}
            onChange={(e) => setRepoQuery(e.target.value)}
          />
          {repoErr && <div className="hint small tone-danger-fg">{repoErr}</div>}
          {!loading && !repoErr && repos.length === 0 && (
            <div className="hint small">
              {status?.authenticated ? tl("Tidak ada repositori yang cocok.") : tl("Masuk ke akun GitHub untuk menelusuri & clone repositori.")}
            </div>
          )}
          {repos.map((r) => (
            <div key={r.nameWithOwner} style={{ border: "1px solid var(--border)", borderRadius: 5, padding: 6, fontSize: 12 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <strong style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" }}>{r.nameWithOwner}</strong>
                <button type="button" className="btn btn-xs btn-claude" onClick={() => void cloneRepo(r.nameWithOwner)}>
                  {tl("Clone")}
                </button>
              </div>
              {r.description && <div className="hint" style={{ fontSize: 11 }}>{r.description}</div>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
