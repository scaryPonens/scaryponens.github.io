import type { StoredCommentRow } from './db.js'
import type { SignedModParams } from './hmac.js'
import { escapeHtml } from './telegram.js'

const SHARED_STYLES = `
  :root {
    color-scheme: light;
    --bg: #faf8f4;
    --surface: #f2eee7;
    --surface-raised: #ffffff;
    --text: #1c1a17;
    --muted: #4a453e;
    --faint: #7c6f64;
    --rule: #282828;
    --border: #dfd9ce;
    --accent: #af3a03;
    --danger: #9d0006;
    --danger-bg: rgba(157, 0, 6, 0.08);
    --danger-border: rgba(157, 0, 6, 0.34);
    --badge-fg: #a34207;
    --badge-bg: rgba(175, 58, 3, 0.075);
    --badge-border: rgba(175, 58, 3, 0.34);
    --font-serif: 'Newsreader', Georgia, 'Times New Roman', serif;
    --font-sans: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
    --font-mono: 'IBM Plex Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  }

  @media (prefers-color-scheme: dark) {
    :root:not([data-theme="light"]) {
      color-scheme: dark;
      --bg: #282828;
      --surface: #32302f;
      --surface-raised: #1d2021;
      --text: #ebdbb2;
      --muted: #d5c4a1;
      --faint: #a89984;
      --rule: #7c6f64;
      --border: #504945;
      --accent: #fe8019;
      --danger: #fb4934;
      --danger-bg: rgba(251, 73, 52, 0.12);
      --danger-border: rgba(251, 73, 52, 0.42);
      --badge-fg: #f09a3e;
      --badge-bg: rgba(240, 154, 62, 0.1);
      --badge-border: rgba(240, 154, 62, 0.38);
    }
  }

  :root.dark,
  :root[data-theme="dark"] {
    color-scheme: dark;
    --bg: #282828;
    --surface: #32302f;
    --surface-raised: #1d2021;
    --text: #ebdbb2;
    --muted: #d5c4a1;
    --faint: #a89984;
    --rule: #7c6f64;
    --border: #504945;
    --accent: #fe8019;
    --danger: #fb4934;
    --danger-bg: rgba(251, 73, 52, 0.12);
    --danger-border: rgba(251, 73, 52, 0.42);
    --badge-fg: #f09a3e;
    --badge-bg: rgba(240, 154, 62, 0.1);
    --badge-border: rgba(240, 154, 62, 0.38);
  }

  * {
    box-sizing: border-box;
    margin: 0;
    padding: 0;
  }

  body {
    background: var(--bg);
    color: var(--text);
    font-family: var(--font-sans);
    font-size: 15px;
    line-height: 1.55;
    -webkit-font-smoothing: antialiased;
    padding: 20px 16px 44px;
  }

  .shell {
    max-width: 480px;
    margin: 0 auto;
  }

  .shell-wide {
    max-width: 640px;
    margin: 0 auto;
  }

  .topbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding-bottom: 14px;
    margin-bottom: 20px;
    border-bottom: 1px solid var(--rule);
  }

  .brand {
    font-family: var(--font-sans);
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.12em;
    text-transform: uppercase;
    color: var(--faint);
    text-decoration: none;
  }

  .theme-btn {
    font-family: var(--font-sans);
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--muted);
    background: transparent;
    border: 1px solid var(--border);
    border-radius: 3px;
    padding: 4px 9px;
    cursor: pointer;
  }

  .card {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 20px 18px;
  }

  .kicker-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 8px;
  }

  .kicker {
    font-family: var(--font-sans);
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.12em;
    text-transform: uppercase;
    color: var(--faint);
  }

  .pill {
    display: inline-flex;
    align-items: center;
    font-family: var(--font-mono);
    font-size: 10px;
    font-weight: 500;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    padding: 3px 7px;
    border-radius: 3px;
    border: 1px solid var(--badge-border);
    background: var(--badge-bg);
    color: var(--badge-fg);
  }

  h1 {
    font-family: var(--font-serif);
    font-size: 1.55rem;
    font-weight: 500;
    line-height: 1.2;
    letter-spacing: -0.02em;
    color: var(--text);
    margin-bottom: 10px;
  }

  .sub {
    color: var(--muted);
    font-size: 14px;
    margin-bottom: 16px;
  }

  .slug-box {
    font-family: var(--font-mono);
    font-size: 12px;
    color: var(--muted);
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 4px;
    padding: 7px 10px;
    margin-bottom: 14px;
    word-break: break-all;
  }

  .slug-box a {
    color: var(--text);
    text-decoration: underline;
    text-underline-offset: 3px;
    text-decoration-color: var(--border);
  }

  .quote {
    background: var(--bg);
    border: 1px solid var(--border);
    border-left: 3px solid var(--accent);
    border-radius: 4px;
    padding: 12px 13px;
    margin-bottom: 16px;
  }

  .quote-meta {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    justify-content: space-between;
    gap: 6px 10px;
    margin-bottom: 6px;
  }

  .quote-author {
    font-weight: 600;
    font-size: 14px;
    color: var(--text);
  }

  .quote-date {
    font-family: var(--font-mono);
    font-size: 11.5px;
    color: var(--faint);
  }

  .quote-body {
    font-size: 14px;
    line-height: 1.55;
    color: var(--muted);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }

  label {
    display: block;
    font-family: var(--font-sans);
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.1em;
    text-transform: uppercase;
    color: var(--faint);
    margin-bottom: 6px;
  }

  input[type="text"],
  textarea {
    width: 100%;
    font-family: var(--font-sans);
    font-size: 15px;
    line-height: 1.5;
    color: var(--text);
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 4px;
    padding: 10px 12px;
    margin-bottom: 14px;
  }

  input[type="text"]:focus,
  textarea:focus {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
    border-color: var(--accent);
  }

  textarea {
    resize: vertical;
    min-height: 116px;
  }

  .btn {
    display: block;
    width: 100%;
    font-family: var(--font-mono);
    font-size: 13px;
    font-weight: 500;
    letter-spacing: 0.03em;
    text-align: center;
    padding: 12px 16px;
    border-radius: 4px;
    border: 1px solid var(--text);
    background: var(--text);
    color: var(--bg);
    cursor: pointer;
    text-decoration: none;
    transition: opacity 0.14s ease, background-color 0.14s ease;
  }

  .btn:hover {
    opacity: 0.9;
  }

  .btn-accent {
    background: var(--accent);
    border-color: var(--accent);
    color: #faf8f4;
  }

  .btn-danger {
    background: var(--danger);
    border-color: var(--danger);
    color: #faf8f4;
  }

  .btn-secondary {
    margin-top: 10px;
    background: transparent;
    border-color: var(--border);
    color: var(--muted);
  }

  .alt-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
    margin-top: 14px;
    padding-top: 12px;
    border-top: 1px solid var(--border);
    font-family: var(--font-mono);
    font-size: 12px;
  }

  .alt-actions a {
    color: var(--muted);
    text-decoration: underline;
    text-underline-offset: 3px;
  }

  .stack {
    display: flex;
    flex-direction: column;
    gap: 16px;
  }

  .item-row {
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 4px;
    padding: 12px 13px;
  }
`

function renderDocument(title: string, bodyHtml: string, wide = false): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex, nofollow">
  <title>${escapeHtml(title)} — Notes Moderation</title>
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500&family=Inter:wght@400;500;600;700&family=Newsreader:opsz,wght@6..72,400;6..72,500&display=swap" rel="stylesheet">
  <style>${SHARED_STYLES}</style>
</head>
<body>
  <main class="${wide ? 'shell-wide' : 'shell'}">
    <header class="topbar">
      <span class="brand">REUBENPETERPAUL.COM · MODERATION</span>
      <button type="button" class="theme-btn" id="mod-theme-btn">Theme</button>
    </header>
    ${bodyHtml}
  </main>
  <script>
    (function() {
      var root = document.documentElement;
      var saved = null;
      try { saved = localStorage.getItem('rpp_mod_theme'); } catch (e) {}
      if (saved === 'dark') root.classList.add('dark');
      if (saved === 'light') root.setAttribute('data-theme', 'light');
      var btn = document.getElementById('mod-theme-btn');
      if (!btn) return;
      btn.addEventListener('click', function() {
        var isDark = root.classList.contains('dark') ||
          (!root.hasAttribute('data-theme') && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
        if (isDark) {
          root.classList.remove('dark');
          root.setAttribute('data-theme', 'light');
          try { localStorage.setItem('rpp_mod_theme', 'light'); } catch (e) {}
        } else {
          root.removeAttribute('data-theme');
          root.classList.add('dark');
          try { localStorage.setItem('rpp_mod_theme', 'dark'); } catch (e) {}
        }
      });
    })();
  </script>
</body>
</html>`
}

function renderCommentPreview(comment: StoredCommentRow | null): string {
  if (!comment) {
    return `<p class="sub">Comment record not found (it may have been removed).</p>`
  }
  const dateLabel = comment.created_at.slice(0, 10)
  let statusNote = ''
  if (comment.status === 'deleted') statusNote = ' · DELETED'
  else if (comment.status === 'quarantined') {
    statusNote = ` · QUARANTINED${comment.quarantine_reason ? ` (${comment.quarantine_reason})` : ''}`
  }
  return `<div class="quote">
    <div class="quote-meta">
      <span class="quote-author">${escapeHtml(comment.author_name)}</span>
      <span class="quote-date">${escapeHtml(dateLabel)}${escapeHtml(statusNote)}</span>
    </div>
    <p class="quote-body">${escapeHtml(comment.body)}</p>
  </div>`
}

function renderSignedHiddenInputs(params: SignedModParams, sig: string): string {
  return [
    `<input type="hidden" name="action" value="${escapeHtml(params.action)}">`,
    `<input type="hidden" name="id" value="${escapeHtml(params.id || '')}">`,
    `<input type="hidden" name="slug" value="${escapeHtml(params.slug || '')}">`,
    `<input type="hidden" name="exp" value="${escapeHtml(String(params.exp))}">`,
    `<input type="hidden" name="sig" value="${escapeHtml(sig)}">`
  ].join('\n        ')
}

export function renderModErrorPage(message: string): string {
  return renderDocument(
    'Moderation error',
    `<section class="card">
      <div class="kicker-row">
        <span class="kicker">ACCESS DENIED</span>
      </div>
      <h1>Unable to verify moderation link</h1>
      <p class="sub">${escapeHtml(message)}</p>
    </section>`
  )
}

export function renderModConfirmPage(opts: {
  params: SignedModParams
  sig: string
  comment: StoredCommentRow | null
  postingPaused: boolean
  siteBaseUrl: string
  extraLinks?: { approveUrl?: string; deleteUrl?: string; blockUrl?: string }
}): string {
  const { params, sig, comment, postingPaused, siteBaseUrl, extraLinks } = opts
  const effectiveSlug = params.slug || comment?.slug || ''
  const pageUrl = effectiveSlug ? `${siteBaseUrl}${effectiveSlug}` : siteBaseUrl
  const hiddenInputs = renderSignedHiddenInputs(params, sig)

  if (params.action === 'approve') {
    const altHtml =
      extraLinks && (extraLinks.deleteUrl || extraLinks.blockUrl)
        ? `<div class="alt-actions">
            ${extraLinks.deleteUrl ? `<a href="${escapeHtml(extraLinks.deleteUrl)}">Delete note</a>` : ''}
            ${extraLinks.blockUrl ? `<a href="${escapeHtml(extraLinks.blockUrl)}">Delete + Block IP</a>` : ''}
          </div>`
        : ''
    return renderDocument(
      'Approve Quarantined Note',
      `<section class="card">
        <div class="kicker-row">
          <span class="kicker">QUARANTINE REVIEW</span>
          <span class="pill">1-TAP APPROVE</span>
        </div>
        <h1>Approve and publish this note?</h1>
        <p class="sub">Promotes this quarantined note to live on the page.</p>
        ${effectiveSlug ? `<div class="slug-box"><a href="${escapeHtml(pageUrl)}">${escapeHtml(effectiveSlug)}</a></div>` : ''}
        ${renderCommentPreview(comment)}
        <form method="POST" action="/mod">
          ${hiddenInputs}
          <button type="submit" class="btn btn-accent">Approve &amp; Publish Note</button>
        </form>
        ${altHtml}
      </section>`
    )
  }

  if (params.action === 'delete') {
    return renderDocument(
      'Confirm Delete',
      `<section class="card">
        <div class="kicker-row">
          <span class="kicker">NOTES &amp; COUNTERPOINTS</span>
          <span class="pill">1-TAP DELETE</span>
        </div>
        <h1>Delete this reader note?</h1>
        ${effectiveSlug ? `<div class="slug-box"><a href="${escapeHtml(pageUrl)}">${escapeHtml(effectiveSlug)}</a></div>` : ''}
        ${renderCommentPreview(comment)}
        <form method="POST" action="/mod">
          ${hiddenInputs}
          <button type="submit" class="btn btn-danger">Confirm Delete</button>
        </form>
      </section>`
    )
  }

  if (params.action === 'block') {
    return renderDocument(
      'Confirm Delete + Block IP',
      `<section class="card">
        <div class="kicker-row">
          <span class="kicker">NOTES &amp; COUNTERPOINTS</span>
          <span class="pill">ABUSE GUARD</span>
        </div>
        <h1>Delete note and block sender IP?</h1>
        <p class="sub">Marks this note deleted and blocks its HMAC-hashed IP from future posts.</p>
        ${effectiveSlug ? `<div class="slug-box"><a href="${escapeHtml(pageUrl)}">${escapeHtml(effectiveSlug)}</a></div>` : ''}
        ${renderCommentPreview(comment)}
        <form method="POST" action="/mod">
          ${hiddenInputs}
          <button type="submit" class="btn btn-danger">Confirm Delete + Block IP</button>
        </form>
      </section>`
    )
  }

  if (params.action === 'reply') {
    const prefill = comment ? `@${comment.author_name} ` : ''
    const altHtml =
      extraLinks && (extraLinks.approveUrl || extraLinks.deleteUrl || extraLinks.blockUrl)
        ? `<div class="alt-actions">
            ${extraLinks.approveUrl && comment?.status === 'quarantined' ? `<a href="${escapeHtml(extraLinks.approveUrl)}">Approve note</a>` : ''}
            ${extraLinks.deleteUrl ? `<a href="${escapeHtml(extraLinks.deleteUrl)}">Delete note</a>` : ''}
            ${extraLinks.blockUrl ? `<a href="${escapeHtml(extraLinks.blockUrl)}">Delete + Block IP</a>` : ''}
          </div>`
        : ''
    return renderDocument(
      'Reply as Reuben',
      `<section class="card">
        <div class="kicker-row">
          <span class="kicker">AUTHOR REPLY</span>
          <span class="pill">AUTHOR</span>
        </div>
        <h1>Reply as Reuben</h1>
        ${effectiveSlug ? `<div class="slug-box"><a href="${escapeHtml(pageUrl)}">${escapeHtml(effectiveSlug)}</a></div>` : ''}
        ${comment ? renderCommentPreview(comment) : ''}
        <form method="POST" action="/mod">
          ${hiddenInputs}
          <label for="reply-body">Note</label>
          <textarea id="reply-body" name="body" rows="4" maxlength="2000" required>${escapeHtml(prefill)}</textarea>
          <button type="submit" class="btn btn-accent">Publish Author Reply</button>
        </form>
        ${altHtml}
      </section>`
    )
  }

  const stateLabel = postingPaused ? 'PAUSED' : 'LIVE'
  const buttonLabel = postingPaused ? 'Resume Public Posting' : 'Pause Public Posting'
  return renderDocument(
    'Toggle Public Posting',
    `<section class="card">
      <div class="kicker-row">
        <span class="kicker">EMERGENCY SWITCH</span>
        <span class="pill">CURRENTLY ${stateLabel}</span>
      </div>
      <h1>Toggle Pause / Resume Public Posting</h1>
      <p class="sub">
        Public guest submissions are currently <strong>${postingPaused ? 'paused' : 'live'}</strong>.
        Existing live notes remain visible on every page.
      </p>
      <form method="POST" action="/mod">
        ${hiddenInputs}
        <button type="submit" class="btn ${postingPaused ? 'btn-accent' : 'btn-danger'}">${buttonLabel}</button>
      </form>
    </section>`
  )
}

export function renderModResultPage(opts: {
  heading: string
  detail: string
  slug?: string
  siteBaseUrl: string
  followUpFormHtml?: string
}): string {
  const pageUrl = opts.slug ? `${opts.siteBaseUrl}${opts.slug}` : opts.siteBaseUrl
  return renderDocument(
    opts.heading,
    `<section class="card">
      <div class="kicker-row">
        <span class="kicker">COMPLETED</span>
        <span class="pill">SAVED</span>
      </div>
      <h1>${escapeHtml(opts.heading)}</h1>
      <p class="sub">${escapeHtml(opts.detail)}</p>
      ${opts.followUpFormHtml || ''}
      <a class="btn btn-secondary" href="${escapeHtml(pageUrl)}">Open ${escapeHtml(opts.slug || 'reubenpeterpaul.com')}</a>
    </section>`
  )
}

export function renderAdminPage(opts: {
  postingPaused: boolean
  counts: { live: number; quarantined: number }
  recentComments: Array<{
    row: StoredCommentRow
    approveUrl: string
    deleteUrl: string
    blockUrl: string
    replyUrl: string
  }>
  pauseForm: { params: SignedModParams; sig: string }
  replyForm: { params: SignedModParams; sig: string }
  siteBaseUrl: string
}): string {
  const pauseHidden = renderSignedHiddenInputs(opts.pauseForm.params, opts.pauseForm.sig)
  const replyHidden = [
    `<input type="hidden" name="action" value="reply">`,
    `<input type="hidden" name="id" value="">`,
    `<input type="hidden" name="exp" value="${escapeHtml(String(opts.replyForm.params.exp))}">`,
    `<input type="hidden" name="sig" value="${escapeHtml(opts.replyForm.sig)}">`
  ].join('\n          ')

  const recentMarkup =
    opts.recentComments.length === 0
      ? `<p class="sub">No live or quarantined notes yet.</p>`
      : `<div class="stack">
          ${opts.recentComments
            .map(({ row, approveUrl, deleteUrl, blockUrl, replyUrl }) => {
              const authorBadge = row.is_author === 1 ? ' <span class="pill">AUTHOR</span>' : ''
              const qBadge =
                row.status === 'quarantined'
                  ? ` <span class="pill">QUARANTINED${row.quarantine_reason ? `: ${escapeHtml(row.quarantine_reason)}` : ''}</span>`
                  : ''
              return `<div class="item-row">
                <div class="quote-meta">
                  <span class="quote-author">${escapeHtml(row.author_name)}${authorBadge}${qBadge}</span>
                  <span class="quote-date">${escapeHtml(row.created_at.slice(0, 10))} · ${escapeHtml(row.slug)}</span>
                </div>
                <p class="quote-body">${escapeHtml(row.body)}</p>
                <div class="alt-actions">
                  ${row.status === 'quarantined' ? `<a href="${escapeHtml(approveUrl)}">Approve</a>` : ''}
                  <a href="${escapeHtml(replyUrl)}">Reply as Reuben</a>
                  <a href="${escapeHtml(deleteUrl)}">Delete</a>
                  <a href="${escapeHtml(blockUrl)}">Delete + Block IP</a>
                </div>
              </div>`
            })
            .join('\n')}
        </div>`

  return renderDocument(
    'Admin',
    `<div class="stack">
      <section class="card">
        <div class="kicker-row">
          <span class="kicker">PUBLIC POSTING</span>
          <span class="pill">${opts.postingPaused ? 'PAUSED' : 'LIVE'}</span>
        </div>
        <h1>Service status</h1>
        <p class="sub">
          Guest posting is currently <strong>${opts.postingPaused ? 'paused' : 'live'}</strong>
          (${opts.counts.live} live · ${opts.counts.quarantined} quarantined).
        </p>
        <form method="POST" action="/mod">
          ${pauseHidden}
          <button type="submit" class="btn ${opts.postingPaused ? 'btn-accent' : 'btn-danger'}">
            ${opts.postingPaused ? 'Resume Public Posting' : 'Pause Public Posting'}
          </button>
        </form>
      </section>

      <section class="card">
        <div class="kicker-row">
          <span class="kicker">AUTHOR COMPOSER</span>
          <span class="pill">AUTHOR</span>
        </div>
        <h1>Post as Reuben</h1>
        <form method="POST" action="/admin/reply">
          ${replyHidden}
          <label for="admin-slug">Page path</label>
          <input id="admin-slug" type="text" name="slug" placeholder="/blog/20261126-orca-bots-on-our-behalf.html" required>
          <label for="admin-body">Note</label>
          <textarea id="admin-body" name="body" rows="4" maxlength="2000" required></textarea>
          <button type="submit" class="btn btn-accent">Publish Author Note</button>
        </form>
      </section>

      <section class="card">
        <div class="kicker-row">
          <span class="kicker">MODERATION QUEUE &amp; LIVE NOTES</span>
          <span class="pill">${opts.recentComments.length}</span>
        </div>
        <h1>Quarantined &amp; recent notes</h1>
        ${recentMarkup}
      </section>
    </div>`,
    true
  )
}
