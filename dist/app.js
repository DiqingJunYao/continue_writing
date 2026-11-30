import {
  BranchlineBackendError,
  callBackend,
  forgetSession,
  isEmailSession,
  isProviderEnabled,
  reauthenticateSession,
  refreshSession,
  requestEmailLink,
  signInWithProvider,
  signOutSession,
  verifyEmailLink,
} from "./backend-client.js";

(() => {
  "use strict";

  const emptyData = () => ({
    users: [],
    stories: [],
    comments: [],
    notifications: [],
    unreadCount: 0,
    auditLog: [],
    truncated: false,
  });

  function normalizeBootstrap(payload = {}) {
    const normalized = {
      users: Array.isArray(payload.users)
        ? payload.users
        : Array.isArray(payload.profiles)
          ? payload.profiles
          : [],
      stories: Array.isArray(payload.stories) ? payload.stories : [],
      comments: Array.isArray(payload.comments) ? payload.comments : [],
      notifications: Array.isArray(payload.notifications)
        ? payload.notifications
        : [],
      unreadCount: 0,
      auditLog: Array.isArray(payload.auditLog) ? payload.auditLog : [],
      truncated: payload.truncated === true,
    };
    normalized.unreadCount =
      Number.isSafeInteger(payload.unreadCount) && payload.unreadCount >= 0
        ? payload.unreadCount
        : normalized.notifications.filter((item) => !item.read).length;
    normalized.stories.forEach((story) => {
      story.likedBy = Array.isArray(story.likedBy) ? story.likedBy : [];
      story.reportedBy = Array.isArray(story.reportedBy)
        ? story.reportedBy
        : [];
      story.likes = Number(story.likes || 0);
      story.views = Number(story.views || 0);
      story.reportCount = Number(story.reportCount || 0);
    });
    normalized.comments.forEach((comment) => {
      comment.likedBy = Array.isArray(comment.likedBy) ? comment.likedBy : [];
      comment.likes = Number(comment.likes || 0);
    });
    return normalized;
  }

  let data = emptyData();
  let session = { userId: null };
  let pendingAuthAction = null;
  let emailSignInReturn = null;
  let emailVerificationToken = null;
  let emailVerificationError = "";
  let activeCommentsStoryId = null;
  let replyTargetId = null;
  let inboxFilter = "all";
  let profileFilter = "stories";
  let publicProfileView = null;
  let storyContext = null;
  let expandedReplyThreads = new Set();
  let commentCursorByStory = new Map();
  let commentLoadInFlight = new Map();
  let commentDraftByStory = new Map();
  let replyDraftByComment = new Map();
  let wheelLocked = false;
  let touchStart = null;
  let backendReady = false;
  let backendLoading = true;
  let backendError = null;
  let refreshRevision = 0;
  let mutationInFlight = false;
  let suspendedEditor = null;
  let inboxReadUpdateInFlight = false;
  let inboxRefreshInFlight = false;

  const main = document.getElementById("main-content");
  const header = document.getElementById("site-header");
  const footer = document.getElementById("site-footer");
  const appDialog = document.getElementById("app-dialog");
  const commentsDialog = document.getElementById("comments-dialog");
  const toastRegion = document.getElementById("toast-region");

  function escapeHTML(value = "") {
    return String(value)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#039;");
  }

  function renderParagraphs(value = "") {
    return String(value)
      .split(/\n\s*\n/)
      .filter(Boolean)
      .map((paragraph) => `<p>${escapeHTML(paragraph)}</p>`)
      .join("");
  }

  function notificationsForUser(userId = currentUser()?.id) {
    if (!userId) return [];
    return data.notifications.filter(
      (notification) => notification.recipientId === userId,
    );
  }

  function icon(name, className = "") {
    const paths = {
      search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
      bell: '<path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9"/><path d="M13.7 21a2 2 0 0 1-3.4 0"/>',
      plus: '<path d="M12 5v14M5 12h14"/>',
      heart:
        '<path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8l1.1 1.1L12 21l7.8-7.5 1.1-1.1a5.5 5.5 0 0 0-.1-7.8Z"/>',
      message:
        '<path d="M21 15a4 4 0 0 1-4 4H8l-5 3V7a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4Z"/>',
      share:
        '<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="m8.6 10.5 6.8-4M8.6 13.5l6.8 4"/>',
      flag: '<path d="M5 22V4"/><path d="M5 4h12l-2 4 2 4H5"/>',
      chevronLeft: '<path d="m15 18-6-6 6-6"/>',
      chevronRight: '<path d="m9 18 6-6-6-6"/>',
      chevronUp: '<path d="m18 15-6-6-6 6"/>',
      chevronDown: '<path d="m6 9 6 6 6-6"/>',
      tree: '<path d="M12 3v18M12 8 7 5M12 12l5-3M12 16l-4 2"/><circle cx="7" cy="5" r="2"/><circle cx="17" cy="9" r="2"/><circle cx="8" cy="18" r="2"/>',
      pen: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4Z"/>',
      home: '<path d="m3 11 9-8 9 8"/><path d="M5 10v10h14V10M9 20v-6h6v6"/>',
      user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
      shield:
        '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"/><path d="m9 12 2 2 4-4"/>',
      logout:
        '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5M21 12H9"/>',
      refresh:
        '<path d="M20 6v6h-6"/><path d="M4 18v-6h6"/><path d="M18.5 9A7 7 0 0 0 6 6.5L4 9m16 6-2 2.5A7 7 0 0 1 5.5 15"/>',
      x: '<path d="M18 6 6 18M6 6l12 12"/>',
      check: '<path d="m20 6-11 11-5-5"/>',
      trash: '<path d="M3 6h18M8 6V4h8v2M19 6l-1 15H6L5 6M10 11v5M14 11v5"/>',
      edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4Z"/>',
      eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
      branch:
        '<path d="M6 3v12a4 4 0 0 0 4 4h8"/><path d="m14 15 4 4-4 4"/><circle cx="6" cy="3" r="2"/><path d="M6 9h7a4 4 0 0 0 4-4V3"/><circle cx="17" cy="3" r="2"/>',
      book: '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20V4H6.5A2.5 2.5 0 0 0 4 6.5Z"/><path d="M4 6.5v13A2.5 2.5 0 0 0 6.5 22H20"/>',
      copy: '<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
      info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/>',
      sparkles:
        '<path d="m12 3-1.2 3.2L8 7.5l2.8 1.3L12 12l1.2-3.2L16 7.5l-2.8-1.3Z"/><path d="m19 14-.8 2.2L16 17l2.2.8L19 20l.8-2.2L22 17l-2.2-.8Z"/><path d="m5 13-.8 2.2L2 16l2.2.8L5 19l.8-2.2L8 16l-2.2-.8Z"/>',
      save: '<path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2Z"/><path d="M17 21v-8H7v8M7 3v5h8"/>',
      alert:
        '<path d="m21.7 18-8-14a2 2 0 0 0-3.4 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.7-3Z"/><path d="M12 9v4M12 17h.01"/>',
      clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
      thumbsUp:
        '<path d="M7 10v12H3V10h4Zm0 10h10.4a2 2 0 0 0 1.9-1.4l2.4-7A2 2 0 0 0 19.8 9H15l.7-3.5A3 3 0 0 0 12.8 2L7 10Z"/>',
      reply: '<path d="m9 17-5-5 5-5"/><path d="M20 18v-2a4 4 0 0 0-4-4H4"/>',
      lock: '<rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>',
      more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
    };
    return `<svg class="${className}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] || paths.info}</svg>`;
  }

  function userById(id) {
    return (
      data.users.find((user) => user.id === id) ||
      storyContext?.data?.users.find((user) => user.id === id) || {
        id: "unknown",
        name: "Former member",
        handle: "",
        initials: "?",
        tone: "green",
        role: "user",
      }
    );
  }

  function storyById(id) {
    return data.stories.find((story) => story.id === id)
      || storyContext?.data?.stories.find((story) => story.id === id);
  }

  function storyTreeEntries() {
    if (!storyContext?.data) return data.stories;
    if (!storyContext.tree) {
      const knownIds = new Set(data.stories.map((story) => story.id));
      storyContext.tree = [
        ...data.stories,
        ...storyContext.data.stories.filter((story) => !knownIds.has(story.id)),
      ];
    }
    return storyContext.tree;
  }

  function currentUser() {
    return session.userId
      ? data.users.find((user) => user.id === session.userId) || null
      : null;
  }

  function avatar(user, size = "") {
    return `<span class="avatar ${size ? `avatar-${size}` : ""}" data-tone="${escapeHTML(user.tone || "green")}" aria-hidden="true">${escapeHTML(user.initials)}</span>`;
  }

  function renderAuthorLink(authorId, content = escapeHTML(userById(authorId).name), className = "") {
    const href = authorProfileHref(authorId);
    return href
      ? `<a class="author-profile-link ${className}" href="${href}">${content}</a>`
      : `<span class="${className}">${content}</span>`;
  }

  function renderAuthorLine(authorId, metadata, size = "") {
    const author = userById(authorId);
    return renderAuthorLink(
      authorId,
      `${avatar(author, size)}<span class="author-copy"><strong>${escapeHTML(author.name)}</strong><span>${escapeHTML(metadata)}</span></span>`,
      "author-line",
    );
  }

  function visibleStories() {
    return data.stories.filter((story) => story.status !== "draft");
  }

  function homeStoryId() {
    const activeRoots = data.stories.filter(
      (story) => story.parentId === null && story.status === "active",
    );
    return (
      activeRoots.find((story) => childrenOf(story.id).length > 0)?.id ||
      activeRoots[0]?.id ||
      data.stories.find(
        (story) => story.parentId === null && story.status !== "draft",
      )?.id ||
      visibleStories()[0]?.id ||
      null
    );
  }

  function storyHref(storyId = null) {
    return storyId ? `#story/${storyId}` : "#story";
  }

  function authorProfileHref(authorId) {
    return typeof authorId === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(authorId)
      ? `#profile/${authorId}`
      : null;
  }

  function homeHref() {
    return storyHref(homeStoryId());
  }

  function compareVersions(left, right) {
    const likes = right.likes - left.likes;
    if (likes) return likes;
    const creationTime = Date.parse(right.createdAt) - Date.parse(left.createdAt);
    if (creationTime) return creationTime;
    if (left.id === right.id) return 0;
    return left.id < right.id ? 1 : -1;
  }

  function childrenOf(storyId) {
    return storyTreeEntries()
      .filter((story) => story.parentId === storyId && story.status !== "draft")
      .sort(compareVersions);
  }

  function siblingsOf(story) {
    if (!story.parentId) return [story];
    return childrenOf(story.parentId);
  }

  function getAncestors(story) {
    const ancestors = [];
    let cursor = story;
    const seen = new Set();
    while (cursor && cursor.parentId && !seen.has(cursor.id)) {
      seen.add(cursor.id);
      const parent = storyById(cursor.parentId);
      if (!parent) break;
      ancestors.unshift(parent);
      cursor = parent;
    }
    return ancestors;
  }

  function getLevel(story) {
    return getAncestors(story).length;
  }

  function descendantCount(storyId) {
    let count = 0;
    const queue = childrenOf(storyId).map((story) => story.id);
    while (queue.length) {
      const id = queue.shift();
      count += 1;
      queue.push(...childrenOf(id).map((story) => story.id));
    }
    return count;
  }

  function commentCount(storyId) {
    return Math.max(0, Number(storyById(storyId)?.commentCount || 0));
  }

  function wordCount(value = "") {
    const segmenter = new Intl.Segmenter(undefined, {
      granularity: "word",
    });
    const segments = segmenter.segment(value);
    let count = 0;
    for (const segment of segments) {
      if (segment.isWordLike) {
        count++;
      }
    }
    return count;
  }

  function formatDate(value) {
    const date = new Date(value);
    if (!value || Number.isNaN(date.getTime())) return "Recently";
    const seconds = Math.round((date.getTime() - Date.now()) / 1000);
    const formatter = new Intl.RelativeTimeFormat(undefined, {
      numeric: "auto",
    });
    if (Math.abs(seconds) < 60) return "just now";
    if (Math.abs(seconds) < 3600)
      return formatter.format(Math.round(seconds / 60), "minute");
    if (Math.abs(seconds) < 86400)
      return formatter.format(Math.round(seconds / 3600), "hour");
    if (Math.abs(seconds) < 604800)
      return formatter.format(Math.round(seconds / 86400), "day");
    return new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(
      date,
    );
  }

  function formatStatus(status) {
    return status.charAt(0).toUpperCase() + status.slice(1);
  }

  function getRoute() {
    const raw = location.hash.replace(/^#\/?/, "");
    const parts = raw.split("/").filter(Boolean);
    if (!parts.length) return { name: "reader", storyId: null };
    if (parts[0] === "email-verify") return { name: "email-verify" };
    if (parts[0] === "story")
      return { name: "reader", storyId: parts[1] || null };
    if (parts[0] === "write" && parts[1] === "continue")
      return { name: "write", mode: "continue", storyId: parts[2] };
    if (parts[0] === "write") return { name: "write", mode: "start" };
    if (parts[0] === "edit")
      return { name: "write", mode: "edit", storyId: parts[1] };
    if (parts[0] === "profile")
      return parts[1] ? { name: "author", userId: parts[1] } : { name: "profile" };
    if (parts[0] === "inbox") return { name: "inbox" };
    if (parts[0] === "admin") return { name: "admin" };
    return { name: "reader", storyId: null };
  }

  function routeTo(path) {
    const normalized = path.startsWith("#") ? path : `#${path}`;
    if (location.hash === normalized) {
      renderApp();
    } else {
      location.hash = normalized;
    }
  }

  function captureEmailVerificationLink() {
    const hash = location.hash;
    if (hash === "#email-verify") return;
    emailVerificationToken = null;
    emailVerificationError = "";
    const prefix = "#email-verify/";
    if (!hash.startsWith(prefix)) return;
    const token = hash.slice(prefix.length);
    if (/^[A-Za-z0-9_.-]{1,2048}$/.test(token)) emailVerificationToken = token;
    // Keep the credential out of rendered markup and the current history URL.
    history.replaceState(null, "", "#email-verify");
  }

  function renderHeader(route) {
    const user = currentUser();
    const unreadCount = user ? data.unreadCount : 0;
    const navIsActive = (name) => (route.name === name ? " active" : "");
    header.innerHTML = `
      <div class="header-inner${user ? "" : " guest-header"}">
        <a class="brand" href="${homeHref()}" aria-label="Branchline home">
          <span class="brand-mark"><span class="brand-dot"></span></span>
          <span class="brand-name">Branchline</span>
        </a>
        <nav class="header-nav" aria-label="Primary navigation">
          <a class="nav-link${navIsActive("reader")}" href="${homeHref()}">Explore</a>
          <a class="nav-link mobile-keep${route.name === "write" ? " active" : ""}" href="#write/start">Start a story</a>
          ${user ? `<a class="nav-link${navIsActive("profile")}" href="#profile">My stories</a>` : ""}
          ${user?.role === "admin" ? `<a class="nav-link${navIsActive("admin")}" href="#admin">Moderation</a>` : ""}
        </nav>
        <div class="header-actions">
          <button class="icon-button search-trigger" type="button" data-action="search" aria-label="Search stories">${icon("search")}</button>
          ${
            user
              ? `
            <button class="icon-button" type="button" data-action="open-inbox" aria-label="Inbox${unreadCount ? `, ${unreadCount} unread` : ""}">
              ${icon("bell")}
              ${unreadCount ? `<span class="notification-badge">${unreadCount > 9 ? "9+" : unreadCount}</span>` : ""}
            </button>
            <button class="avatar-button" type="button" data-action="user-menu" aria-label="Open account menu">${avatar(user, "sm")}</button>
          `
              : `
            <button class="button button-quiet" type="button" data-action="sign-in">Sign in</button>
            <button class="button button-primary" type="button" data-action="sign-up">Sign up</button>
          `
          }
        </div>
      </div>
    `;
  }

  function renderFooter() {
    footer.innerHTML = `
      <div class="footer-inner">
        <div class="footer-brand"><span class="brand-mark"><span class="brand-dot"></span></span>Branchline</div>
        <p class="footer-copy">Stories don't have to end where one writer stops. Choose a branch, add your voice, and leave the next door open.</p>
        <nav class="footer-links" aria-label="Footer navigation">
          <a class="footer-link" href="${homeHref()}">Explore stories</a>
          <a class="footer-link" href="#write/start">Start writing</a>
          <button class="footer-link" type="button" data-action="about">How it works</button>
          <button class="footer-link" type="button" data-action="community-guidelines">Community guidelines</button>
        </nav>
      </div>
    `;
  }

  function showToast(message, type = "success") {
    const toast = document.createElement("div");
    toast.className = "toast";
    toast.setAttribute("role", "status");
    toast.innerHTML = `<span class="toast-icon">${icon(type === "success" ? "check" : "info")}</span><span>${escapeHTML(message)}</span>`;
    toastRegion.appendChild(toast);
    window.setTimeout(() => {
      toast.classList.add("removing");
      window.setTimeout(() => toast.remove(), 190);
    }, 3400);
  }

  function backendMessage(
    error,
    fallback = "Branchline could not reach the shared service. Try again.",
  ) {
    if (error instanceof BranchlineBackendError && error.message)
      return error.message;
    return typeof error?.message === "string" && error.message
      ? error.message
      : fallback;
  }

  function renderBackendState() {
    renderHeader({ name: "reader" });
    footer.hidden = true;
    const failed = Boolean(backendError);
    main.innerHTML = `
      <section class="auth-wall" aria-live="polite">
        <div class="auth-wall-card">
          <div class="auth-mark">${icon(failed ? "alert" : "branch")}</div>
          <h1>${failed ? "Branchline is temporarily unavailable." : "Opening the shared story tree…"}</h1>
          <p>${escapeHTML(failed ? backendMessage(backendError) : "Loading the latest stories, comments, and branches.")}</p>
          ${failed ? `<button class="button button-primary" type="button" data-action="retry-backend">Try again</button>` : ""}
        </div>
      </section>
    `;
  }

  function setSession(userId) {
    if (session.userId === userId) return;
    session = { userId };
    publicProfileView = null;
    storyContext = null;
    data.comments = [];
    commentCursorByStory.clear();
    commentLoadInFlight.clear();
    commentDraftByStory.clear();
    replyDraftByComment.clear();
    expandedReplyThreads.clear();
    replyTargetId = null;
  }

  async function refreshSharedData({ render = true } = {}) {
    const revision = ++refreshRevision;
    try {
      const payload = await callBackend("bootstrap");
      if (revision !== refreshRevision) return false;
      const nextData = normalizeBootstrap(payload);
      const oldContext = storyContext;
      const route = getRoute();
      const activeStoryId = storyContextId(route);
      const refreshContext = oldContext?.data && oldContext.storyId === activeStoryId
        && needsStoryContext(route, activeStoryId, nextData);
      const focused = refreshContext ? await fetchStoryContext(activeStoryId) : null;
      if (revision !== refreshRevision) return false;
      setSession(payload.currentUser?.id || null);
      if (storyContextId(getRoute()) === activeStoryId) storyContext = focused;
      if (storyContext) storyContext.tree = null;
      const cachedComments = data.comments;
      const cachedUsers = data.users;
      const activeStoryIds = new Set(
        [...nextData.stories, ...(storyContext?.data?.stories || [])]
          .filter((story) => story.status === "active")
          .map((story) => story.id),
      );
      nextData.comments = cachedComments.filter((comment) =>
        activeStoryIds.has(comment.storyId),
      );
      const commentAuthorIds = new Set(
        nextData.comments.map((comment) => comment.authorId).filter(Boolean),
      );
      cachedUsers.forEach((profile) => {
        if (
          commentAuthorIds.has(profile.id) &&
          !nextData.users.some((candidate) => candidate.id === profile.id)
        ) {
          nextData.users.push(profile);
        }
      });
      data = nextData;
      if (
        payload.currentUser &&
        !data.users.some((user) => user.id === payload.currentUser.id)
      ) {
        data.users.push(payload.currentUser);
      }
      backendReady = true;
      backendLoading = false;
      backendError = null;
      if (render) renderApp();
      return true;
    } catch (error) {
      if (revision !== refreshRevision) return false;
      backendLoading = false;
      backendError = error;
      if (!backendReady && render) renderBackendState();
      else showToast(backendMessage(error), "info");
      return false;
    }
  }

  function setMutationBusy(busy) {
    mutationInFlight = busy;
    document.body.toggleAttribute("aria-busy", busy);
    document.querySelectorAll("button").forEach((button) => {
      if (busy && !button.disabled) {
        button.disabled = true;
        button.dataset.backendBusyDisabled = "true";
      } else if (!busy && button.dataset.backendBusyDisabled === "true") {
        button.disabled = false;
        delete button.dataset.backendBusyDisabled;
      }
    });
  }

  async function recoverExpiredSession(error, previousUserId) {
    if (error?.code !== "unauthenticated" || !previousUserId) return;
    const editor = document.getElementById("story-editor");
    const values = editor ? Object.fromEntries(new FormData(editor)) : null;
    const route = location.hash;
    const refreshed = await refreshSharedData({ render: false });
    if (!refreshed || session.userId === previousUserId) return;

    closeComments();
    closeAppDialog();
    if (session.userId) {
      await refreshSession().catch(() => {});
      renderApp();
      return;
    }

    forgetSession();
    if (values && route === location.hash) {
      suspendedEditor = { route, userId: previousUserId, values };
    }
    renderApp();
    openAuthModal("Your session ended. Sign in again to continue.");
  }

  function restoreSuspendedEditor() {
    const saved = suspendedEditor;
    suspendedEditor = null;
    const editor = document.getElementById("story-editor");
    if (
      !editor ||
      !saved ||
      saved.userId !== session.userId ||
      saved.route !== location.hash
    )
      return;
    for (const [name, value] of Object.entries(saved.values)) {
      const field = editor.elements.namedItem(name);
      if (!field) continue;
      field.value = value;
      field.dispatchEvent(new Event("input", { bubbles: true }));
    }
  }

  async function runMutation(name, payload = {}, { refresh = true } = {}) {
    if (mutationInFlight) {
      showToast("Please wait for the current change to finish.", "info");
      return null;
    }
    const previousUserId = session.userId;
    setMutationBusy(true);
    try {
      const result = await callBackend(name, payload, {
        expectedUser: previousUserId,
      });
      if (refresh) {
        const refreshed = await refreshSharedData({ render: false });
        if (!refreshed) {
          backendReady = false;
          renderBackendState();
          return null;
        }
      }
      return result;
    } catch (error) {
      await recoverExpiredSession(error, previousUserId);
      showToast(backendMessage(error), "info");
      return null;
    } finally {
      setMutationBusy(false);
    }
  }

  async function bootBackend() {
    backendLoading = true;
    backendError = null;
    renderBackendState();
    try {
      await refreshSession();
      await refreshSharedData();
    } catch (error) {
      backendLoading = false;
      backendError = error;
      renderBackendState();
    }
  }

  function closeAppDialog() {
    if (appDialog.open) appDialog.close();
    appDialog.classList.remove("wide-dialog");
    appDialog.replaceChildren();
    if (!commentsDialog.open) document.body.classList.remove("dialog-open");
  }

  function openDialog({
    title,
    subtitle = "",
    body = "",
    actions = "",
    wide = false,
    onReady = null,
  }) {
    appDialog.classList.toggle("wide-dialog", wide);
    appDialog.innerHTML = `
      <div class="dialog-shell">
        <div class="dialog-header">
          <div class="dialog-heading">
            <h2 id="dialog-title">${escapeHTML(title)}</h2>
            ${subtitle ? `<p>${escapeHTML(subtitle)}</p>` : ""}
          </div>
          <button class="plain-icon-button dialog-close" type="button" data-action="close-dialog" aria-label="Close dialog">${icon("x")}</button>
        </div>
        <div class="dialog-body">${body}</div>
        ${actions ? `<div class="dialog-actions">${actions}</div>` : ""}
      </div>
    `;
    document.body.classList.add("dialog-open");
    if (!appDialog.open) appDialog.showModal();
    if (onReady) requestAnimationFrame(() => onReady(appDialog));
  }

  function openAuthModal(
    reason = "",
    afterAuth = null,
    { mode = "signin", email = "" } = {},
  ) {
    pendingAuthAction = afterAuth;
    const googleEnabled = isProviderEnabled("google");
    const facebookEnabled = isProviderEnabled("facebook");
    const emailEnabled = isProviderEnabled("email");
    const signingUp = mode === "signup";
    const emailDisabled = emailEnabled ? "" : "disabled";
    openDialog({
      title: signingUp ? "Sign up for Branchline" : "Sign in to Branchline",
      subtitle: reason,
      onReady: (dialog) => dialog.querySelector(emailEnabled ? "#sign-in-email" : '[data-action="auth-switch"]')?.focus(),
      body: `
        <div class="auth-intro">
          <form id="email-sign-in-form" class="email-sign-in-form" data-mode="${signingUp ? "signup" : "signin"}" aria-label="${signingUp ? "Sign up with email" : "Sign in with email"}" aria-describedby="email-help">
            <label class="field-label" for="sign-in-email">Email address</label>
            <input class="text-input" id="sign-in-email" name="email" type="email" autocomplete="email" maxlength="254" value="${escapeHTML(email)}" required ${emailDisabled}>
            ${signingUp ? `
              <label class="field-label" for="sign-in-name">Display name <span class="field-hint">Optional</span></label>
              <input class="text-input" id="sign-in-name" name="displayName" autocomplete="nickname" maxlength="80" ${emailDisabled}>
            ` : ""}
            <p id="email-help" class="email-sign-in-help">${emailEnabled
              ? signingUp ? "Verify your address to create your account." : "We’ll email you a one-time link to sign in."
              : "Email delivery is currently unavailable."}</p>
            <button class="button button-primary" type="submit" ${emailDisabled}>${signingUp ? "Send verification link" : "Send sign-in link"}</button>
            <p class="email-sign-in-status" role="status"></p>
          </form>
          <div class="oauth-stack">
            <button class="oauth-button" type="button" data-oauth="google" ${googleEnabled ? "" : "disabled"}>
              <span class="oauth-logo google">G</span><span>Continue with Google</span><span class="oauth-arrow">›</span>
            </button>
            <button class="oauth-button" type="button" data-oauth="facebook" ${facebookEnabled ? "" : "disabled"}>
              <span class="oauth-logo facebook">f</span><span>Continue with Facebook</span><span class="oauth-arrow">›</span>
            </button>
          </div>
          <p class="auth-mode-switch">
            ${signingUp ? "Already have an account?" : "New to Branchline?"}
            <button class="text-button" type="button" data-action="auth-switch" data-mode="${signingUp ? "signin" : "signup"}">${signingUp ? "Sign in" : "Sign up"}</button>
          </p>
        </div>
      `,
    });
  }

  function requireAuth(action, reason) {
    if (currentUser()) {
      action();
      return;
    }
    openAuthModal(reason, action);
  }

  async function signIn(provider) {
    if (mutationInFlight) return;
    mutationInFlight = true;
    const route = location.hash;
    const pending = pendingAuthAction;
    try {
      const signedIn = await signInWithProvider(provider);
      if (!(await refreshSharedData({ render: false }))) return;
      if (session.userId !== signedIn.uid) {
        renderApp();
        throw new BranchlineBackendError(
          "unauthenticated",
          "Your Branchline session could not be confirmed. Sign in again.",
        );
      }
      const action =
        appDialog.open &&
        route === location.hash &&
        pending === pendingAuthAction
          ? pending
          : null;
      closeAppDialog();
      pendingAuthAction = null;
      renderApp();
      restoreSuspendedEditor();
      showToast(
        `Signed in with ${provider === "facebook" ? "Facebook" : "Google"}.`,
      );
      if (action) window.setTimeout(action, 80);
    } catch (error) {
      showToast(backendMessage(error), "info");
    } finally {
      mutationInFlight = false;
    }
  }

  async function sendEmailSignIn(form) {
    if (mutationInFlight || !isProviderEnabled("email")) return;
    const button = form.querySelector('button[type="submit"]');
    const status = form.querySelector('[role="status"]');
    const fields = new FormData(form);
    const route = getRoute().name === "email-verify" ? homeHref() : location.hash;
    const afterAuth = pendingAuthAction;
    mutationInFlight = true;
    button.disabled = true;
    status.textContent = "Sending your email…";
    try {
      await requestEmailLink({
        mode: form.dataset.mode,
        email: String(fields.get("email") || "").trim(),
        displayName: String(fields.get("displayName") || "").trim(),
      });
      emailSignInReturn = { route, afterAuth };
      status.textContent = "Check your email. Open the link within 15 minutes in this same browser.";
    } catch (error) {
      status.textContent = backendMessage(error, "The email could not be sent. Try again.");
    } finally {
      mutationInFlight = false;
      button.disabled = false;
    }
  }

  function renderEmailVerification() {
    const hasToken = Boolean(emailVerificationToken);
    main.innerHTML = `
      <section class="auth-wall">
        <div class="auth-wall-card">
          <div class="auth-mark">${icon("lock")}</div>
          <h1>Verify your email</h1>
          <p>${hasToken ? "Confirm the link to finish signing in or verifying your account." : "Open the link from your email to verify your address."}</p>
          ${emailVerificationError ? `<p role="alert">${escapeHTML(emailVerificationError)}</p>` : ""}
          ${hasToken ? '<button class="button button-primary" type="button" data-action="verify-email">Verify email and continue</button>' : ""}
          ${!hasToken || emailVerificationError ? '<button class="button button-secondary" type="button" data-action="sign-in">Get a new sign-in link</button> <button class="button button-secondary" type="button" data-action="sign-up">Sign up</button>' : ""}
          <br><br>
          <a class="back-link" href="${homeHref()}">${icon("chevronLeft")} Return to Branchline</a>
        </div>
      </section>
    `;
  }

  async function confirmEmailVerification() {
    const token = emailVerificationToken;
    if (mutationInFlight || !token) return;
    setMutationBusy(true);
    try {
      const verified = await verifyEmailLink(token);
      const stillConfirming = emailVerificationToken === token && getRoute().name === "email-verify";
      if (!stillConfirming) {
        await refreshSession();
        await refreshSharedData({ render: false });
        renderHeader(getRoute());
        return;
      }
      emailVerificationToken = null;
      emailVerificationError = "";
      const returning = emailSignInReturn;
      const reauthenticated = verified.mode === "reauth";
      emailSignInReturn = null;
      pendingAuthAction = null;
      history.replaceState(null, "", reauthenticated ? "#profile" : returning?.route || homeHref());
      await bootBackend();
      if (session.userId === verified.user?.uid) {
        restoreSuspendedEditor();
        showToast(reauthenticated
          ? "Email verified. Return to Account data to continue deleting your account."
          : "Email verified. You are signed in.");
        if (!reauthenticated && returning?.afterAuth) {
          window.setTimeout(returning.afterAuth, 80);
        }
      }
    } catch (error) {
      if (getRoute().name !== "email-verify" || emailVerificationToken !== token) return;
      emailVerificationError = backendMessage(error, "This link could not be verified. Request another sign-in link.");
      renderEmailVerification();
    } finally {
      setMutationBusy(false);
    }
  }

  function renderAuthWall(title, message) {
    main.innerHTML = `
      <section class="auth-wall">
        <div class="auth-wall-card">
          <div class="auth-mark">${icon("lock")}</div>
          <h1>${escapeHTML(title)}</h1>
          <p>${escapeHTML(message)}</p>
          <button class="button button-primary" type="button" data-action="sign-in-route">${isProviderEnabled("email") ? "Sign in to Branchline" : "Sign in with Google or Facebook"}</button>
          <br><br>
          <a class="back-link" href="${homeHref()}">${icon("chevronLeft")} Keep reading as a guest</a>
        </div>
      </section>
    `;
  }

  function openUserMenu() {
    const user = currentUser();
    if (!user) return;
    openDialog({
      title: "Account",
      body: `
        <div class="user-menu">
          <div class="user-menu-header">
            ${avatar(user)}
            <div><strong>${escapeHTML(user.name)}</strong><span>${escapeHTML(user.handle)} · ${user.role === "admin" ? "Administrator" : "Member"}</span></div>
          </div>
          <div class="user-menu-links">
            <a class="user-menu-link" href="#profile" data-action="close-dialog">${icon("user")} My profile</a>
            <a class="user-menu-link" href="#inbox" data-action="close-dialog">${icon("bell")} Inbox</a>
            ${user.role === "admin" ? `<a class="user-menu-link" href="#admin" data-action="close-dialog">${icon("shield")} Moderation</a>` : ""}
            <button class="user-menu-link danger" type="button" data-action="sign-out">${icon("logout")} Sign out</button>
          </div>
        </div>
      `,
    });
  }

  function openInfoDialog(type) {
    const isGuidelines = type === "guidelines";
    openDialog({
      title: isGuidelines ? "Community guidelines" : "How Branchline works",
      body: isGuidelines
        ? `
        <p>Build on each other with care. Keep continuations relevant to the story, credit the branch you inherit, and avoid harassment, hate, explicit exploitation, or personal information.</p>
        <p>Use the visible <strong>Report</strong> control for content that breaks these rules. A fourth distinct report automatically hides the chapter for administrator review; the branch itself stays connected.</p>
      `
        : `
        <p>Every chapter is a node in a story tree. Scroll down to follow a continuation, scroll up to return to its parent, and use the left and right controls to compare alternate versions written from the same chapter.</p>
        <p>Removed chapters become placeholders instead of disappearing, so the stories written after them remain discoverable. Guests can read and share; signed-in members can write, react, comment, and report.</p>
      `,
    });
  }

  async function fetchStoryContext(storyId, view = { storyId, data: null, error: null }) {
    try {
      view.data = normalizeBootstrap(await callBackend("getStoryContext", { storyId }));
    } catch (error) {
      view.error = error;
    }
    return view;
  }

  async function loadStoryContext(storyId) {
    const view = { storyId, data: null, error: null };
    storyContext = view;
    await fetchStoryContext(storyId, view);
    const route = getRoute();
    if (storyContext === view && storyContextId(route) === storyId) renderApp();
  }

  function storyContextId(route) {
    return route.storyId || (route.name === "reader" && data.truncated ? homeStoryId() : null);
  }

  function needsStoryContext(route, storyId, snapshot = data) {
    if (!storyId) return false;
    const story = snapshot.stories.find((entry) => entry.id === storyId);
    return !story || (route.name === "reader" && snapshot.truncated && story.status !== "draft");
  }

  function ensureStoryContext(route) {
    const storyId = storyContextId(route);
    if (!needsStoryContext(route, storyId)) {
      storyContext = null;
      return true;
    }
    if (storyContext?.storyId !== storyId) void loadStoryContext(storyId);
    if (storyContext?.data) return true;
    if (storyContext?.error) {
      if (data.stories.some((story) => story.id === storyId)) return true;
      main.innerHTML = `<div class="empty-state"><h1>Chapter unavailable</h1>
        <p>${escapeHTML(backendMessage(storyContext.error))}</p>
        <a href="${homeHref()}" class="button button-secondary">Explore stories</a></div>`;
    } else {
      main.innerHTML = '<div class="empty-state" role="status">Loading chapter…</div>';
    }
    return false;
  }

  function renderApp() {
    if (!backendReady) {
      renderBackendState();
      return;
    }
    const route = getRoute();
    if (route.name !== "author") publicProfileView = null;
    renderHeader(route);
    renderFooter();
    footer.hidden = false;

    if ((route.name === "reader" || route.name === "write") && !ensureStoryContext(route)) return;
    if (route.name !== "reader" && route.name !== "write") storyContext = null;

    if (route.name === "reader") {
      renderReader(route.storyId);
    } else if (route.name === "write") {
      renderWriter(route);
    } else if (route.name === "profile") {
      renderProfile();
    } else if (route.name === "author") {
      renderPublicProfile(route.userId);
    } else if (route.name === "inbox") {
      renderInbox();
    } else if (route.name === "admin") {
      renderAdmin();
    } else if (route.name === "email-verify") {
      renderEmailVerification();
    }

    document.title =
      route.name === "reader"
        ? "Branchline — Every story can become many"
        : route.name === "email-verify" ? "Verify email — Branchline"
        : route.name === "author" ? "Writer profile — Branchline"
          : `${route.name.charAt(0).toUpperCase() + route.name.slice(1)} — Branchline`;
  }

  function renderLineage(story) {
    const path = [...getAncestors(story), story];
    return `
      <div class="rail-card">
        <div class="rail-card-inner">
          <p class="rail-title">Your path</p>
          <ol class="lineage-list">
            ${path
              .map(
                (item, index) => `
              <li class="lineage-item ${item.id === story.id ? "current" : ""}">
                <span class="lineage-node"></span>
                <button class="lineage-link" type="button" data-story-id="${item.id}" ${item.id === story.id ? 'aria-current="page"' : ""}>
                  <span class="sr-only">Level ${index}: </span>${escapeHTML(item.status === "active" ? item.title : item.status === "reported" ? "Reported chapter" : "Deleted chapter")}
                </button>
              </li>
            `,
              )
              .join("")}
          </ol>
        </div>
      </div>
    `;
  }

  function renderReaderKey() {
    return `
      <div class="rail-card">
        <div class="rail-card-inner">
          <p class="rail-title">Move through the tree</p>
          <div class="reader-key">
            <div class="key-row"><span class="keycap">↑</span><span>Return to the parent chapter</span></div>
            <div class="key-row"><span class="keycap">↓</span><span>Follow a continuation</span></div>
            <div class="key-row"><span class="keycap">↔</span><span>Compare alternate versions</span></div>
          </div>
        </div>
      </div>
    `;
  }

  function renderBranchMap(story) {
    const children = childrenOf(story.id);
    if (!children.length) {
      return `
        <div class="rail-card rail-start-card">
          <div class="branch-art">${icon("branch")}</div>
          <h3>${story.status === "active" ? "This branch is waiting." : "No later branches yet."}</h3>
          <p>${story.status === "active" ? "Be the first to decide what happens after this chapter." : "This unavailable chapter remains connected, but it cannot receive new continuations."}</p>
          ${story.status === "active" ? `<button class="button" type="button" data-action="continue-story" data-story-id="${story.id}">Continue it</button>` : ""}
        </div>
      `;
    }

    const selectedId = children[0].id;
    return `
      <div class="rail-card branch-map">
        <div class="branch-map-header">
          <h3>Next branches</h3>
          <p>${children.length} ${children.length === 1 ? "continuation" : "different directions"}</p>
        </div>
        <ul class="mini-branch-list">
          ${children
            .map(
              (child) => `
            <li class="mini-branch-item mini-branch-button profile-link-card ${child.id === selectedId ? "selected" : ""}">
              <span class="mini-branch-dot"></span>
              <div class="mini-branch-copy">
                <strong><button class="profile-link-card-control" type="button" data-select-child="${child.id}">${escapeHTML(child.status === "active" ? child.title : child.status === "reported" ? "Reported chapter" : "Deleted chapter")}</button></strong>
                <span>${child.status === "active" ? `${renderAuthorLink(child.authorId)} · ${child.likes} likes` : "Content unavailable · branch preserved"}</span>
              </div>
            </li>
          `,
            )
            .join("")}
        </ul>
      </div>
      ${
        story.status === "active"
          ? `
        <div class="rail-card rail-start-card">
          <div class="branch-art">${icon("pen")}</div>
          <h3>Take it somewhere new.</h3>
          <p>Your continuation becomes another branch at the next level.</p>
          <button class="button" type="button" data-action="continue-story" data-story-id="${story.id}">Write a version</button>
        </div>
      `
          : ""
      }
    `;
  }

  function renderTombstone(story) {
    const descendants = descendantCount(story.id);
    const reported = story.status === "reported";
    return `
      <div class="tombstone-content">
        <div class="tombstone-inner">
          <div class="tombstone-icon ${reported ? "reported" : ""}">${icon(reported ? "flag" : "trash")}</div>
          <h2 id="tombstone-title">${reported ? "This chapter is under review" : "This chapter was deleted"}</h2>
          <p>${reported ? "The chapter is hidden after community reports and is awaiting an administrator decision." : "The author removed this chapter. Its place in the story is preserved so later continuations stay connected."}</p>
          ${descendants ? `<span class="continuation-note">${icon("branch")} ${descendants} ${descendants === 1 ? "later chapter remains" : "later chapters remain"}</span>` : ""}
        </div>
      </div>
    `;
  }

  function renderStoryCard(story) {
    const siblings = siblingsOf(story);
    const siblingIndex = siblings.findIndex((item) => item.id === story.id);
    const level = getLevel(story);
    const children = childrenOf(story.id);
    const user = currentUser();
    const isLiked = Boolean(user && story.likedBy.includes(user.id));
    const isActive = story.status === "active";
    const versionLabel =
      level === 0
        ? `Root ${siblingIndex + 1} of ${siblings.length}`
        : `Version ${siblingIndex + 1} of ${siblings.length}`;
    const parent = story.parentId ? storyById(story.parentId) : null;
    const parentLabel =
      parent?.status === "active" ? parent.title : "Unavailable chapter";

    return `
      <article class="story-card" id="story-card" aria-labelledby="${isActive ? "story-title" : "tombstone-title"}" tabindex="0">
        <div class="story-card-header">
          <div class="version-nav">
            <button class="version-button" type="button" data-story-nav="left" aria-label="Previous version" ${siblingIndex <= 0 ? "disabled" : ""}>${icon("chevronLeft")}</button>
          </div>
          <div class="version-meta">
            <p class="version-eyebrow">Level ${level}</p>
            <p class="version-text">${escapeHTML(versionLabel)}${parent ? ` · after “${escapeHTML(parentLabel)}”` : ""}</p>
          </div>
          <div class="version-nav end">
            <button class="version-button" type="button" data-story-nav="right" aria-label="Next version" ${siblingIndex >= siblings.length - 1 ? "disabled" : ""}>${icon("chevronRight")}</button>
          </div>
        </div>

        ${
          isActive
            ? `
          <div class="story-card-content">
            <div class="story-topline">
              ${renderAuthorLine(story.authorId, `${formatDate(story.createdAt)} · ${story.genre}`)}
              <button class="report-button" type="button" data-action="report-story" data-story-id="${story.id}" aria-label="Report this chapter">${icon("flag")}<span>Report</span></button>
            </div>
            <h2 class="story-title" id="story-title">${escapeHTML(story.title)}</h2>
            ${story.deck ? `<p class="story-deck">${escapeHTML(story.deck)}</p>` : ""}
            <div class="story-body">${renderParagraphs(story.body)}</div>
          </div>
          <div class="story-card-footer" role="group" aria-label="Story actions">
            <button class="action-button ${isLiked ? "active" : ""}" type="button" data-action="like-story" data-story-id="${story.id}" aria-label="${isLiked ? "Unlike" : "Like"} this chapter, ${story.likes} likes" aria-pressed="${isLiked}">
              ${icon("heart")}<span class="action-label">Like</span><span>${story.likes}</span>
            </button>
            <button class="action-button" type="button" data-action="open-comments" data-story-id="${story.id}" aria-label="Open comments, ${commentCount(story.id)} comments">
              ${icon("message")}<span class="action-label">Comments</span><span>${commentCount(story.id)}</span>
            </button>
            <button class="action-button" type="button" data-action="share-story" data-story-id="${story.id}" aria-label="Share this chapter">
              ${icon("share")}<span class="action-label">Share</span>
            </button>
            <button class="action-button continue-action" type="button" data-action="continue-story" data-story-id="${story.id}" aria-label="Continue writing after this chapter">
              ${icon("pen")}<span class="action-label">Continue</span>
            </button>
          </div>
        `
            : `
          ${renderTombstone(story)}
          <div class="story-card-footer" role="group" aria-label="Story actions">
            <button class="action-button" type="button" data-action="share-story" data-story-id="${story.id}" aria-label="Share this branch">${icon("share")}<span class="action-label">Share branch</span></button>
            ${children.length ? `<span class="action-button" aria-hidden="true">${icon("branch")}<span class="action-label">Path preserved</span></span>` : ""}
          </div>
        `
        }
      </article>
    `;
  }

  function renderRootGrid() {
    const roots = data.stories.filter(
      (story) => story.parentId === null && story.status !== "draft",
    );
    return roots
      .map((story) => {
        const author = userById(story.authorId);
        const isActive = story.status === "active";
        const bodyPreview = isActive
          ? story.body.split(/\n\s*\n/)[0]
          : "This root chapter is currently unavailable, but its story tree remains accessible.";
        return `
        <article class="root-card profile-link-card">
          <span class="root-card-top"><span>${isActive ? escapeHTML(story.genre) : "Unavailable"}</span><span>${isActive ? `${story.likes.toLocaleString()} likes` : "Path preserved"}</span></span>
          <h3><a class="profile-link-card-control" href="${storyHref(story.id)}">${escapeHTML(isActive ? story.title : story.status === "reported" ? "Reported story" : "Deleted story")}</a></h3>
          <p>${escapeHTML(bodyPreview)}</p>
          <span class="root-card-footer">
            ${isActive ? renderAuthorLink(story.authorId, `${avatar(author, "sm")} ${escapeHTML(author.name)}`, "root-author") : `<span class="root-author">${icon("branch")} Content unavailable</span>`}
            <span class="branch-stat">${descendantCount(story.id)} branches</span>
          </span>
        </article>
      `;
      })
      .join("");
  }

  function renderReader(requestedStoryId) {
    const story = storyById(requestedStoryId) || storyById(homeStoryId());
    if (!story) {
      main.innerHTML = `<div class="empty-state"><h2>No stories yet</h2><button class="button button-primary" data-action="start-story">Start the first one</button></div>`;
      return;
    }
    if (story.status === "draft") {
      const user = currentUser();
      const isOwner = user?.id === story.authorId;
      main.innerHTML = `
        <section class="auth-wall">
          <div class="auth-wall-card">
            <div class="auth-mark">${icon("edit")}</div>
            <h1>${isOwner ? "This chapter is still a draft." : "This chapter is not published."}</h1>
            <p>${isOwner ? "Continue editing it from your private drafts. It has not been added to the public story tree." : "Only the author can open this draft."}</p>
            ${isOwner ? `<a class="button button-primary" href="#edit/${story.id}">Edit draft</a>` : ""}
            <br><br><a class="back-link" href="${story.parentId ? storyHref(story.parentId) : homeHref()}">${icon("chevronLeft")} Return to published stories</a>
          </div>
        </section>
      `;
      return;
    }
    const parent = story.parentId ? storyById(story.parentId) : null;
    const children = childrenOf(story.id);
    const selectedChild = children[0];

    main.innerHTML = `
      <div class="reader-page">
        <section class="reader-intro" aria-labelledby="reader-heading">
          <div class="reader-intro-inner">
            <div>
              <p class="intro-label">Collaborative fiction, one branch at a time</p>
              <h1 id="reader-heading">Every story can become <em>many.</em></h1>
            </div>
            <button class="button button-coral" type="button" data-action="start-story">${icon("plus")} Start a story</button>
          </div>
        </section>

        ${data.truncated ? `<div class="capacity-notice" role="status">${icon("alert")} <span>Some older paths are outside the current reader view.</span></div>` : ""}

        <section class="reader-stage" aria-label="Story reader">
          <div class="stage-grid">
            <aside class="reader-rail left-rail" aria-label="Story path">
              ${renderLineage(story)}
              ${renderReaderKey()}
            </aside>

            <div class="story-column">
              <div class="vertical-nav">
                <button class="vertical-nav-button" type="button" data-story-nav="up" ${parent ? "" : "disabled"}>
                  ${icon("chevronUp")} ${parent ? `Level ${getLevel(story) - 1} · ${escapeHTML(parent.status === "active" ? parent.title : "Previous chapter")}` : "Beginning of this story"}
                </button>
              </div>

              ${renderStoryCard(story)}

              <div class="vertical-nav">
                ${
                  children.length
                    ? `
                  <button class="branch-choice-button" type="button" data-action="pick-branch" data-story-id="${story.id}">
                    ${icon("chevronDown")}
                    <span>${children.length === 1 ? `Continue to ${escapeHTML(selectedChild?.status === "active" ? selectedChild.title : "the next chapter")}` : `Choose from ${children.length} continuations`}</span>
                    <span class="branch-count">${children.length}</span>
                  </button>
                `
                    : story.status === "active"
                      ? `
                  <button class="vertical-nav-button" type="button" data-action="continue-story" data-story-id="${story.id}">
                    ${icon("pen")} End of this branch · write what happens next
                  </button>
                `
                      : `
                  <div class="vertical-nav-button disabled" aria-label="No later chapter is connected">
                    ${icon("branch")} No later chapter is connected
                  </div>
                `
                }
              </div>
              <p class="stage-caption">Use the visible controls or arrow keys. Scroll navigation activates only when the full chapter fits on screen.</p>
            </div>

            <aside class="reader-rail right-rail" aria-label="Available continuations">
              ${renderBranchMap(story)}
            </aside>
          </div>
        </section>

        <section class="start-story-section" aria-labelledby="start-heading">
          <div class="start-story-inner">
            <div class="start-story-copy">
              <p class="section-kicker">Begin a new tree</p>
              <h2 id="start-heading">Give someone a place to begin.</h2>
              <p>Write the opening. Set the mood, leave a door ajar, and let other writers surprise you with where they take it.</p>
              <button class="button button-primary" type="button" data-action="start-story">${icon("pen")} Start a new story</button>
            </div>
            <div class="prompt-card" aria-label="Daily writing prompt">
              <p class="prompt-label">A spark, if you want one</p>
              <p class="prompt-text">“The package arrived twelve years late, and it was addressed in my own handwriting.”</p>
              <p class="prompt-meta">Today's community prompt</p>
            </div>
          </div>
        </section>

        <section class="explore-section" aria-labelledby="explore-heading">
          <div class="explore-inner">
            <div class="explore-header">
              <div><p class="section-kicker">Story beginnings</p><h2 id="explore-heading">Find another path in.</h2></div>
              <p>Each beginning grows its own tree. Pick one and see how many directions a single idea can travel.</p>
            </div>
            <div class="root-grid">${renderRootGrid()}</div>
          </div>
        </section>
      </div>
    `;

    requestAnimationFrame(bindReaderGestures);
  }

  function navigateStory(direction) {
    const route = getRoute();
    const story = storyById(route.storyId) || storyById(homeStoryId());
    if (!story) return;
    const siblings = siblingsOf(story);
    const index = siblings.findIndex((item) => item.id === story.id);
    let target = null;

    if (direction === "left" && index > 0) target = siblings[index - 1];
    if (direction === "right" && index < siblings.length - 1)
      target = siblings[index + 1];
    if (direction === "up" && story.parentId)
      target = storyById(story.parentId);
    if (direction === "down") target = childrenOf(story.id)[0];

    if (target) {
      const card = document.getElementById("story-card");
      if (card) card.classList.add("is-transitioning");
      window.setTimeout(() => routeTo(`story/${target.id}`), 110);
    } else if (direction === "down" && story.status === "active") {
      requireAuth(
        () => routeTo(`write/continue/${story.id}`),
        "Sign in to continue this branch.",
      );
    }
  }

  function bindReaderGestures() {
    const card = document.getElementById("story-card");
    if (!card) return;
    const cardFitsViewport = () =>
      card.scrollHeight <= Math.max(520, window.innerHeight - 120);

    card.addEventListener(
      "wheel",
      (event) => {
        if (
          appDialog.open ||
          commentsDialog.open ||
          wheelLocked ||
          Math.abs(event.deltaY) < 46
        )
          return;
        if (event.target.closest("button, input, textarea, select")) return;
        if (!cardFitsViewport()) return;
        event.preventDefault();
        wheelLocked = true;
        navigateStory(event.deltaY > 0 ? "down" : "up");
        window.setTimeout(() => {
          wheelLocked = false;
        }, 760);
      },
      { passive: false },
    );

    card.addEventListener(
      "touchstart",
      (event) => {
        const touch = event.changedTouches[0];
        touchStart = { x: touch.clientX, y: touch.clientY };
      },
      { passive: true },
    );

    card.addEventListener(
      "touchend",
      (event) => {
        if (!touchStart) return;
        const touch = event.changedTouches[0];
        const dx = touch.clientX - touchStart.x;
        const dy = touch.clientY - touchStart.y;
        touchStart = null;
        if (Math.max(Math.abs(dx), Math.abs(dy)) < 72) return;
        if (Math.abs(dx) > Math.abs(dy))
          navigateStory(dx > 0 ? "left" : "right");
        else if (cardFitsViewport()) navigateStory(dy > 0 ? "up" : "down");
      },
      { passive: true },
    );
  }

  function openBranchPicker(storyId) {
    const story = storyById(storyId);
    const children = childrenOf(storyId);
    if (!story || !children.length) return;
    const selected = children[0].id;
    openDialog({
      title: "Choose the next branch",
      subtitle:
        story.status === "active"
          ? `All of these continue “${story.title}.”`
          : "The previous chapter is unavailable, but its later branches remain connected.",
      body: `<div class="branch-picker-list">
        ${children
          .map((child, index) => {
            return `
            <div class="branch-option profile-link-card ${child.id === selected ? "selected" : ""}">
              <span class="branch-number">${index + 1}</span>
              <div class="branch-option-copy">
                <strong><button class="profile-link-card-control" type="button" data-choose-branch="${child.id}">${escapeHTML(child.status === "active" ? child.title : child.status === "reported" ? "Reported chapter" : "Deleted chapter")}</button></strong>
                <span>${child.status === "active" ? `by ${renderAuthorLink(child.authorId)} · ${child.likes} likes · ${commentCount(child.id)} comments` : "Content unavailable · branch preserved"}</span>
              </div>
              ${icon("chevronRight")}
            </div>
          `;
          })
          .join("")}
      </div>`,
      wide: true,
    });
  }

  async function toggleStoryLike(storyId) {
    const story = storyById(storyId);
    const user = currentUser();
    if (!story || !user || story.status !== "active") return;
    const result = await runMutation("toggleStoryLike", { storyId });
    if (!result) return;
    renderApp();
    if (result.liked) showToast("Added to your liked stories.");
  }

  function openShareDialog(storyId) {
    const story = storyById(storyId);
    if (!story) return;
    const shareUrl = `${location.origin}${location.pathname}#story/${story.id}`;
    openDialog({
      title: "Share this branch",
      subtitle: "The link opens this exact chapter in its story tree.",
      body: `
        <div class="share-preview"><strong>${escapeHTML(story.status === "active" ? story.title : "A chapter on Branchline")}</strong><span>${escapeHTML(shareUrl)}</span></div>
        <div class="copy-row">
          <input id="share-url" type="text" readonly value="${escapeHTML(shareUrl)}" aria-label="Story link">
          <button class="button button-primary" type="button" data-action="copy-share-link">${icon("copy")} Copy link</button>
        </div>
        ${navigator.share ? `<button class="button button-secondary" style="width:100%;margin-top:10px" type="button" data-action="native-share" data-story-id="${story.id}">${icon("share")} More sharing options</button>` : ""}
      `,
    });
  }

  async function copyShareLink() {
    const field = document.getElementById("share-url");
    if (!field) return;
    try {
      await navigator.clipboard.writeText(field.value);
    } catch {
      field.select();
      document.execCommand("copy");
    }
    closeAppDialog();
    showToast("Story link copied.");
  }

  async function nativeShare(storyId) {
    const story = storyById(storyId);
    if (!story || !navigator.share) return;
    try {
      await navigator.share({
        title: story.status === "active" ? story.title : "A Branchline story",
        text: "Read this branch and choose where the story goes next.",
        url: `${location.origin}${location.pathname}#story/${story.id}`,
      });
    } catch (error) {
      if (error?.name !== "AbortError")
        showToast("Sharing was not available.", "info");
    }
  }

  function openReportDialog(storyId) {
    const story = storyById(storyId);
    const user = currentUser();
    if (!story || !user || story.status !== "active") return;
    if (story.reportedBy.includes(user.id)) {
      showToast("You already reported this chapter.", "info");
      return;
    }
    openDialog({
      title: "Report this chapter?",
      subtitle: "Reports help the community stay thoughtful and safe.",
      body: `
        <div class="confirm-illustration">${icon("flag")}</div>
        <p>Report <strong>“${escapeHTML(story.title)}”</strong> for administrator review? You won't be able to report it again.</p>
        <p>When a chapter receives more than three distinct reports, its content is hidden automatically. The placeholder and all later branches remain connected.</p>
      `,
      actions: `
        <button class="button button-secondary" type="button" data-action="close-dialog">Cancel</button>
        <button class="button button-danger" type="button" data-action="confirm-report" data-story-id="${story.id}">${icon("flag")} Confirm report</button>
      `,
    });
  }

  async function confirmReport(storyId) {
    const story = storyById(storyId);
    const user = currentUser();
    if (
      !story ||
      !user ||
      story.status !== "active" ||
      story.reportedBy.includes(user.id)
    )
      return;
    const result = await runMutation("reportStory", { storyId });
    if (!result) return;
    closeAppDialog();
    renderApp();
    showToast(
      result.status === "reported"
        ? "Report recorded. This chapter is now hidden for review."
        : "Report recorded. Thank you for letting us know.",
    );
  }

  function renderComment(comment, isReply = false) {
    const author = userById(comment.authorId);
    const user = currentUser();
    const deleted = comment.status !== "active";
    const liked = Boolean(user && comment.likedBy.includes(user.id));
    const replyTo = comment.replyToCommentId
      ? data.comments.find((item) => item.id === comment.replyToCommentId)
      : null;
    const replyToUser = replyTo ? userById(replyTo.authorId) : null;
    return `
      <div class="comment-row ${deleted ? "deleted-comment" : ""}" data-comment-id="${comment.id}">
        <div class="comment-content">
          <div class="comment-meta">
            ${renderAuthorLink(comment.authorId, `${avatar(author, "sm")}<strong>${escapeHTML(author.name)}</strong>`, "comment-author")}
            <span class="comment-time">${escapeHTML(formatDate(comment.createdAt))}</span>
          </div>
          <p class="comment-text">${deleted ? "This comment was removed with its author's account." : `${isReply && replyToUser ? `${renderAuthorLink(replyTo.authorId, `@${escapeHTML(replyToUser.name.split(" ")[0])}`, "replying-to")} ` : ""}${escapeHTML(comment.text)}`}</p>
          ${
            deleted
              ? ""
              : `<div class="comment-actions">
            <button class="text-button ${liked ? "active" : ""}" type="button" data-comment-like="${comment.id}" aria-pressed="${liked}" aria-label="${liked ? "Unlike" : "Like"} this comment, ${comment.likes} ${comment.likes === 1 ? "like" : "likes"}">${icon("thumbsUp")} ${comment.likes}</button>
            <button class="text-button" type="button" data-comment-reply="${comment.id}">${icon("reply")} Reply</button>
          </div>`
          }
        </div>
      </div>
    `;
  }

  function renderCommentsBody(storyId) {
    const story = storyById(storyId);
    if (!story) return "";
    const comments = data.comments.filter(
      (comment) =>
        comment.storyId === storyId &&
        (comment.status === "active" || comment.deletionSource === "account"),
    );
    const roots = comments.filter((comment) => !comment.parentCommentId);
    const user = currentUser();
    const loadState = commentLoadInFlight.get(storyId);
    const loading = Boolean(loadState);
    const replaceComposer = Boolean(loadState?.replaceComposer);
    const nextCursor = commentCursorByStory.get(storyId);
    const composer =
      user && replaceComposer
        ? `
      <div class="comment-composer" aria-live="polite">
        <div class="guest-comment-gate"><p>Loading the conversation…</p></div>
      </div>
    `
        : user
          ? `
      <form class="comment-composer" id="comment-form" data-story-id="${storyId}">
        <div class="composer-row">
          ${avatar(user, "sm")}
          <div class="composer-field">
            <label class="sr-only" for="comment-text">Add a comment</label>
            <textarea id="comment-text" name="comment" placeholder="Add to the conversation…" maxlength="600" required>${escapeHTML(commentDraftByStory.get(storyId) || "")}</textarea>
            <div class="composer-actions"><span class="composer-hint">Keep it kind and story-focused.</span><button class="button button-primary button-small" type="submit">Comment</button></div>
          </div>
        </div>
      </form>
    `
          : `
      <div class="comment-composer">
        <div class="guest-comment-gate"><p>Sign in to join the conversation.</p><button class="button button-primary button-small" type="button" data-action="comment-sign-in">Sign in</button></div>
      </div>
    `;

    return `
      <div class="comments-shell">
        <div class="comments-header">
          <div><h2 id="comments-title">Comments <span>${Number(story.commentCount || 0)}</span></h2><p>On “${escapeHTML(story.status === "active" ? story.title : "this chapter")}”</p></div>
          <button class="plain-icon-button" type="button" data-action="close-comments" aria-label="Close comments">${icon("x")}</button>
        </div>
        ${composer}
        <div class="comments-scroll" tabindex="-1">
          ${
            roots.length
              ? roots
                  .map((comment) => {
                    const replies = comments.filter(
                      (reply) => reply.parentCommentId === comment.id,
                    );
                    const expanded = expandedReplyThreads.has(comment.id);
                    const target = replyTargetId
                      ? data.comments.find((item) => item.id === replyTargetId)
                      : null;
                    const replyBelongsHere =
                      target &&
                      (target.id === comment.id ||
                        target.parentCommentId === comment.id);
                    return `
              <article class="comment-thread">
                ${renderComment(comment)}
                ${
                  replies.length
                    ? `
                  <button class="text-button view-replies" type="button" data-toggle-replies="${comment.id}">${icon(expanded ? "chevronUp" : "chevronDown")} ${expanded ? "Hide" : "View"} ${replies.length} ${replies.length === 1 ? "reply" : "replies"}</button>
                  ${expanded ? `<div class="reply-list">${replies.map((reply) => renderComment(reply, true)).join("")}</div>` : ""}
                `
                    : ""
                }
                ${
                  user && replyBelongsHere
                    ? `
                  <form class="inline-reply-form" data-root-comment-id="${comment.id}" data-reply-to-id="${target.id}">
                    <textarea name="reply" maxlength="600" required aria-label="Reply to ${escapeHTML(userById(target.authorId).name)}" placeholder="Reply to ${escapeHTML(userById(target.authorId).name.split(" ")[0])}…">${escapeHTML(replyDraftByComment.get(target.id) || "")}</textarea>
                    <button class="button button-primary button-small" type="submit">Reply</button>
                  </form>
                `
                    : ""
                }
              </article>
            `;
                  })
                  .join("")
              : loading
                ? `
            <div class="empty-comments" aria-live="polite">${icon("clock")}<p>Loading comments…</p></div>
          `
                : `
            <div class="empty-comments">${icon("message")}<p>No comments yet. Start the conversation.</p></div>
          `
          }
          ${nextCursor ? `<button class="button button-secondary" type="button" data-action="load-more-comments" data-story-id="${storyId}" ${loading ? "disabled" : ""}>${loading ? "Loading…" : "Load more comments"}</button>` : ""}
        </div>
      </div>
    `;
  }

  function openComments(storyId) {
    activeCommentsStoryId = storyId;
    replyTargetId = null;
    const loading = loadStoryComments(storyId, { reset: true });
    commentsDialog.innerHTML = renderCommentsBody(storyId);
    document.body.classList.add("dialog-open");
    if (!commentsDialog.open) commentsDialog.showModal();
    void loading;
  }

  function captureCommentsUi() {
    if (!commentsDialog.open) return null;
    const active = document.activeElement;
    const replyForm = active?.closest?.(".inline-reply-form");
    const commentDraft =
      commentsDialog.querySelector("#comment-text")?.value || "";
    const replyDrafts = [
      ...commentsDialog.querySelectorAll(".inline-reply-form"),
    ].map((form) => ({
      replyToId: form.dataset.replyToId,
      value: form.querySelector("textarea")?.value || "",
    }));
    if (activeCommentsStoryId)
      commentDraftByStory.set(activeCommentsStoryId, commentDraft);
    replyDrafts.forEach(({ replyToId, value }) =>
      replyDraftByComment.set(replyToId, value),
    );
    let focus = null;
    if (active?.id === "comment-text") focus = { kind: "comment" };
    else if (active?.matches?.('[data-action="load-more-comments"]'))
      focus = { kind: "load-more" };
    else if (active?.matches?.("[data-comment-like]"))
      focus = { kind: "comment-like", id: active.dataset.commentLike };
    else if (active?.matches?.("[data-comment-reply]"))
      focus = { kind: "comment-reply", id: active.dataset.commentReply };
    else if (active?.matches?.("[data-toggle-replies]"))
      focus = { kind: "toggle-replies", id: active.dataset.toggleReplies };
    else if (replyForm)
      focus = { kind: "reply", replyToId: replyForm.dataset.replyToId };
    return {
      scrollTop:
        commentsDialog.querySelector(".comments-scroll")?.scrollTop || 0,
      commentDraft,
      replyDrafts,
      focus,
    };
  }

  function restoreCommentsUi(state) {
    if (!state || !commentsDialog.open) return;
    const commentField = commentsDialog.querySelector("#comment-text");
    if (commentField) commentField.value = state.commentDraft;
    state.replyDrafts.forEach(({ replyToId, value }) => {
      const field = commentsDialog.querySelector(
        `.inline-reply-form[data-reply-to-id="${replyToId}"] textarea`,
      );
      if (field) field.value = value;
    });
    const scroll = commentsDialog.querySelector(".comments-scroll");
    let focusTarget = null;
    if (state.focus?.kind === "comment") focusTarget = commentField;
    if (state.focus?.kind === "reply") {
      focusTarget = commentsDialog.querySelector(
        `.inline-reply-form[data-reply-to-id="${state.focus.replyToId}"] textarea`,
      );
    }
    if (state.focus?.kind === "load-more") {
      focusTarget =
        commentsDialog.querySelector('[data-action="load-more-comments"]') ||
        scroll;
    }
    if (state.focus?.kind === "comment-like") {
      focusTarget = commentsDialog.querySelector(
        `[data-comment-like="${state.focus.id}"]`,
      );
    }
    if (state.focus?.kind === "comment-reply") {
      focusTarget = commentsDialog.querySelector(
        `[data-comment-reply="${state.focus.id}"]`,
      );
    }
    if (state.focus?.kind === "toggle-replies") {
      focusTarget = commentsDialog.querySelector(
        `[data-toggle-replies="${state.focus.id}"]`,
      );
    }
    focusTarget?.focus({ preventScroll: true });
    if (scroll) scroll.scrollTop = state.scrollTop;
  }

  async function loadStoryComments(storyId, options = {}) {
    const reset = options.reset === true;
    const preserveUi = options.preserveUi ?? !reset;
    const silent = options.silent === true;
    if (commentLoadInFlight.has(storyId)) return false;
    const cursor = reset ? null : commentCursorByStory.get(storyId);
    if (!reset && !cursor) return false;
    const uiState = preserveUi ? captureCommentsUi() : null;
    const loadToken = {
      id: Symbol(storyId),
      replaceComposer: reset && !preserveUi,
    };
    commentLoadInFlight.set(storyId, loadToken);
    if (loadToken.replaceComposer) {
      refreshComments();
    } else {
      const button = commentsDialog.querySelector(
        '[data-action="load-more-comments"]',
      );
      if (button) {
        button.disabled = true;
        button.textContent = "Loading…";
      }
    }
    try {
      const result = await callBackend("getStoryComments", {
        storyId,
        ...(cursor ? { cursor } : {}),
      });
      if (commentLoadInFlight.get(storyId) !== loadToken) return false;
      if (reset)
        data.comments = data.comments.filter(
          (comment) => comment.storyId !== storyId,
        );
      for (const comment of result.comments || []) {
        comment.likedBy = Array.isArray(comment.likedBy) ? comment.likedBy : [];
        comment.likes = Number(comment.likes || 0);
        const index = data.comments.findIndex(
          (candidate) => candidate.id === comment.id,
        );
        if (index >= 0) data.comments[index] = comment;
        else data.comments.push(comment);
      }
      for (const profile of result.users || []) {
        const index = data.users.findIndex(
          (candidate) => candidate.id === profile.id,
        );
        if (index >= 0)
          data.users[index] = { ...data.users[index], ...profile };
        else data.users.push({ ...profile, role: "user" });
      }
      commentCursorByStory.set(storyId, result.nextCursor || null);
      return true;
    } catch (error) {
      if (!silent)
        showToast(
          backendMessage(error, "Comments could not be loaded. Try again."),
          "info",
        );
      return false;
    } finally {
      if (commentLoadInFlight.get(storyId) === loadToken) {
        commentLoadInFlight.delete(storyId);
        refreshComments();
        restoreCommentsUi(uiState);
      }
    }
  }

  function refreshComments() {
    if (!activeCommentsStoryId || !commentsDialog.open) return;
    commentsDialog.innerHTML = renderCommentsBody(activeCommentsStoryId);
  }

  function closeComments() {
    if (commentsDialog.open) commentsDialog.close();
    commentsDialog.replaceChildren();
    activeCommentsStoryId = null;
    replyTargetId = null;
    if (!appDialog.open) document.body.classList.remove("dialog-open");
  }

  function cacheComment(comment) {
    const normalized = {
      ...comment,
      likedBy: Array.isArray(comment.likedBy) ? comment.likedBy : [],
      likes: Number(comment.likes || 0),
    };
    const index = data.comments.findIndex(
      (candidate) => candidate.id === normalized.id,
    );
    if (index >= 0) data.comments[index] = normalized;
    else data.comments.push(normalized);
    return normalized;
  }

  function toggleCommentLike(commentId) {
    requireAuth(async () => {
      const comment = data.comments.find((item) => item.id === commentId);
      const user = currentUser();
      if (!comment || !user || comment.status !== "active") return;
      const storyId = comment.storyId;
      const result = await runMutation("toggleCommentLike", { commentId });
      if (!result) return;
      comment.likes = Number(result.likes || 0);
      comment.likedBy = result.liked ? [user.id] : [];
      await loadStoryComments(storyId, {
        reset: true,
        preserveUi: true,
        silent: true,
      });
      refreshComments();
    }, "Sign in to like comments.");
  }

  function beginReply(commentId) {
    requireAuth(() => {
      const comment = data.comments.find((item) => item.id === commentId);
      if (!comment) return;
      const uiState = captureCommentsUi();
      replyTargetId = commentId;
      const rootId = comment.parentCommentId || comment.id;
      expandedReplyThreads.add(rootId);
      refreshComments();
      restoreCommentsUi(uiState);
      requestAnimationFrame(() =>
        commentsDialog.querySelector(".inline-reply-form textarea")?.focus(),
      );
    }, "Sign in to reply to this comment.");
  }

  async function addComment(storyId, text) {
    const user = currentUser();
    const story = storyById(storyId);
    if (!user || !story || story.status !== "active" || !text.trim()) return;
    const result = await runMutation("addComment", {
      storyId,
      text: text.trim(),
    });
    if (!result) return;
    cacheComment(result);
    commentDraftByStory.delete(storyId);
    await loadStoryComments(storyId, { reset: true, silent: true });
    refreshComments();
    renderHeader(getRoute());
    showToast("Comment posted.");
  }

  async function addReply(rootCommentId, replyToId, text) {
    const user = currentUser();
    const target = data.comments.find((item) => item.id === replyToId);
    const story = target ? storyById(target.storyId) : null;
    if (
      !user ||
      !target ||
      target.status !== "active" ||
      story?.status !== "active" ||
      !text.trim()
    )
      return;
    const verifiedRootId = target.parentCommentId || target.id;
    if (rootCommentId !== verifiedRootId) return;
    const result = await runMutation("addReply", {
      replyToCommentId: replyToId,
      text: text.trim(),
    });
    if (!result) return;
    cacheComment(result);
    replyDraftByComment.delete(replyToId);
    replyTargetId = null;
    expandedReplyThreads.add(verifiedRootId);
    await loadStoryComments(target.storyId, { reset: true, silent: true });
    refreshComments();
    showToast("Reply posted.");
  }

  function renderWriter(route) {
    footer.hidden = true;
    const user = currentUser();
    if (!user) {
      renderAuthWall(
        route.mode === "edit"
          ? "Sign in to edit your chapter."
          : "Sign in to write on Branchline.",
        "Guests can read every branch, but writing is for registered members.",
      );
      return;
    }

    const sourceStory = route.storyId ? storyById(route.storyId) : null;
    const editing = route.mode === "edit";
    const continuing = route.mode === "continue";

    if ((editing || continuing) && !sourceStory) {
      main.innerHTML = `<div class="auth-wall"><div class="auth-wall-card"><h1>Chapter not found</h1><p>This chapter may no longer exist.</p><a class="button button-primary" href="${homeHref()}">Back to stories</a></div></div>`;
      return;
    }

    if (editing && sourceStory.authorId !== user.id) {
      main.innerHTML = `<div class="auth-wall"><div class="auth-wall-card"><div class="auth-mark">${icon("lock")}</div><h1>This chapter belongs to someone else.</h1><p>Writers can only edit their own work. You can still add a new continuation.</p><a class="button button-primary" href="#story/${sourceStory.id}">Read the chapter</a></div></div>`;
      return;
    }

    if (editing && !["active", "draft"].includes(sourceStory.status)) {
      main.innerHTML = `<div class="auth-wall"><div class="auth-wall-card"><div class="auth-mark">${icon("shield")}</div><h1>This chapter can't be edited.</h1><p>Deleted and reported chapters must be reviewed by an administrator. Editing cannot restore them.</p><a class="button button-primary" href="#story/${sourceStory.id}">Return to the branch</a></div></div>`;
      return;
    }

    if (continuing && sourceStory.status !== "active") {
      main.innerHTML = `<div class="auth-wall"><div class="auth-wall-card"><div class="auth-mark">${icon("branch")}</div><h1>This chapter can't be continued.</h1><p>Its path is preserved for existing descendants, but new continuations are paused while it is unavailable.</p><a class="button button-primary" href="#story/${sourceStory.id}">Return to the branch</a></div></div>`;
      return;
    }

    const formStory = editing ? sourceStory : null;
    const parentStory = continuing
      ? sourceStory
      : editing && sourceStory.parentId
        ? storyById(sourceStory.parentId)
        : null;
    const modeTitle = editing
      ? "Edit chapter"
      : continuing
        ? "Continue this story"
        : "Start a new story";
    const modeSubtitle = editing
      ? `Updating “${sourceStory.title}”`
      : continuing
        ? `Writing after “${sourceStory.title}”`
        : "Plant the first chapter of a new story tree";
    const isRootMode = !parentStory;
    const backHref =
      editing && sourceStory.status === "draft"
        ? "#profile"
        : editing || continuing
          ? storyHref(sourceStory.id)
          : homeHref();

    main.innerHTML = `
      <div class="writer-page">
        <div class="writer-topbar">
          <div class="writer-topbar-inner">
            <a class="back-link" href="${backHref}">${icon("chevronLeft")} Back</a>
            <div class="writer-heading"><h1>${escapeHTML(modeTitle)}</h1><p>${escapeHTML(modeSubtitle)}</p></div>
            <span class="save-state" id="save-state"><span class="save-state-dot"></span>${formStory ? `Last saved ${escapeHTML(formatDate(formStory.updatedAt))}` : "Draft ready"}</span>
            <button class="button button-secondary button-small" type="button" data-action="preview-draft">${icon("eye")} Preview</button>
          </div>
        </div>

        <div class="writer-layout ${isRootMode ? "root-mode" : ""}">
          ${
            parentStory
              ? `
            <aside class="reference-panel" aria-label="Previous chapter">
              <div class="panel-header"><div><h2>Previous chapter</h2><p>Read-only reference · scrolls independently</p></div><span class="level-tag">Level ${getLevel(parentStory)}</span></div>
              ${
                parentStory.status === "active"
                  ? `
                <div class="reference-scroll">
                  ${renderAuthorLine(parentStory.authorId, formatDate(parentStory.createdAt), "sm")}
                  <h3>${escapeHTML(parentStory.title)}</h3>
                  <div class="reference-story-body">${renderParagraphs(parentStory.body)}</div>
                </div>
              `
                  : `
                <div class="tombstone-content">
                  <div class="tombstone-inner">
                    <div class="tombstone-icon ${parentStory.status === "reported" ? "reported" : ""}">${icon(parentStory.status === "reported" ? "flag" : "trash")}</div>
                    <h3>Previous chapter unavailable</h3>
                    <p>Its content is hidden, but your chapter remains connected to the story tree.</p>
                  </div>
                </div>
              `
              }
            </aside>
          `
              : ""
          }

          <section class="editor-panel">
            <div class="panel-header"><div><h2>${editing ? "Your chapter" : "New chapter"}</h2><p>${editing ? "Changes replace your current version" : continuing ? "A new version at the next level" : "A new level 0 beginning"}</p></div>${editing ? `<span class="status-badge ${sourceStory.status}">${formatStatus(sourceStory.status)}</span>` : ""}</div>
            <form class="editor-form" id="story-editor" data-mode="${route.mode}" ${route.storyId ? `data-story-id="${route.storyId}"` : ""}>
              <div class="editor-scroll">
                <div class="field-group">
                  <div class="field-label-row"><label class="field-label" for="story-title-input">Chapter title</label><span class="field-count" id="title-count">${formStory?.title.length || 0}/80</span></div>
                  <input class="text-input title-input" id="story-title-input" name="title" type="text" maxlength="80" placeholder="Give this chapter a memorable name" value="${escapeHTML(formStory?.title || "")}" required>
                </div>

                <div class="field-group">
                  <div class="field-label-row"><label class="field-label" for="story-deck-input">One-line hook <span class="field-hint">optional</span></label><span class="field-count" id="deck-count">${formStory?.deck.length || 0}/140</span></div>
                  <textarea class="text-area summary-area" id="story-deck-input" name="deck" maxlength="140" placeholder="A hint of what this path holds…">${escapeHTML(formStory?.deck || "")}</textarea>
                </div>

                <div class="field-group">
                  <div class="field-label-row"><label class="field-label" for="story-body-input">Story</label><span class="field-count" id="word-count">${wordCount(formStory?.body || "")} words</span></div>
                  <textarea class="text-area" id="story-body-input" name="body" maxlength="8000" placeholder="Write what happens next…" required>${escapeHTML(formStory?.body || "")}</textarea>
                </div>

                <div class="field-group">
                  <div class="field-label-row"><label class="field-label" for="story-genre-input">Genre</label></div>
                  <select class="select-input" id="story-genre-input" name="genre">
                    ${["Speculative", "Fantasy", "Mystery", "Adventure", "Romance", "Science fiction", "Horror", "Magical realism", "Literary"].map((genre) => `<option ${formStory?.genre === genre ? "selected" : ""}>${genre}</option>`).join("")}
                  </select>
                </div>

                <div class="writing-tip">${icon("sparkles")}<span><strong>Leave a door open.</strong> The best Branchline chapters feel complete enough to satisfy and unfinished enough to invite another writer in.</span></div>
              </div>
              <div class="editor-footer">
                <span class="editor-note">${continuing ? `This becomes level ${getLevel(sourceStory) + 1}.` : editing ? "Your branch links stay unchanged." : "This becomes a new root story."}</span>
                ${!editing || sourceStory.status === "draft" ? `<button class="button button-secondary" type="button" data-action="save-draft">${icon("save")} Save draft</button>` : ""}
                <button class="button button-primary" type="submit">${editing && sourceStory.status === "active" ? "Save changes" : "Publish chapter"}</button>
              </div>
            </form>
          </section>
        </div>
      </div>
    `;
  }

  function readEditorValues() {
    const form = document.getElementById("story-editor");
    if (!form) return null;
    const formData = new FormData(form);
    return {
      title: String(formData.get("title") || "").trim(),
      deck: String(formData.get("deck") || "").trim(),
      body: String(formData.get("body") || "").trim(),
      genre: String(formData.get("genre") || "Speculative"),
    };
  }

  function validateEditor(values, allowShortDraft = false) {
    if (!values?.title) {
      document.getElementById("story-title-input")?.focus();
      showToast("Give your chapter a title before saving.", "info");
      return false;
    }
    if (!allowShortDraft && wordCount(values.body) < 8) {
      document.getElementById("story-body-input")?.focus();
      showToast("Write at least a few sentences before publishing.", "info");
      return false;
    }
    return true;
  }

  async function saveStoryFromEditor(asDraft = false) {
    const form = document.getElementById("story-editor");
    const user = currentUser();
    const values = readEditorValues();
    if (!form || !user || !validateEditor(values, asDraft)) return;
    const mode = form.dataset.mode;
    const sourceId = form.dataset.storyId;
    const payload = { ...values };
    let parentId = null;
    let wasDraft = false;

    if (mode === "edit") {
      const story = storyById(sourceId);
      if (
        !story ||
        story.authorId !== user.id ||
        !["active", "draft"].includes(story.status)
      )
        return;
      if (asDraft) {
        if (story.status !== "draft") {
          showToast(
            "Published chapters stay live while editing. Use Save changes when you're ready.",
            "info",
          );
          return;
        }
        payload.asDraft = true;
      }
      wasDraft = story.status === "draft";
      parentId = story.parentId || null;
      payload.storyId = story.id;
      if (!asDraft && wasDraft) payload.publish = true;
    } else {
      const parent = mode === "continue" ? storyById(sourceId) : null;
      if (mode === "continue" && (!parent || parent.status !== "active"))
        return;
      parentId = parent?.id || null;
      if (parentId) payload.parentId = parentId;
      if (asDraft) payload.asDraft = true;
    }

    const result = await runMutation("saveStory", payload);
    if (!result) return;
    if (result.status === "draft") {
      showToast(
        result.created ? "Draft saved to your profile." : "Draft updated.",
      );
      routeTo("profile");
      return;
    }
    showToast(
      wasDraft
        ? "Draft published."
        : mode === "edit"
          ? "Changes published."
          : parentId
            ? "Your continuation is live."
            : "Your new story is live.",
    );
    routeTo(`story/${result.storyId}`);
  }

  function previewDraft() {
    const values = readEditorValues();
    if (!values) return;
    openDialog({
      title: values.title || "Untitled chapter",
      subtitle: `${wordCount(values.body)} words · Preview only`,
      wide: true,
      body: `
        ${values.deck ? `<p class="story-deck">${escapeHTML(values.deck)}</p>` : ""}
        <div class="story-body">${values.body ? renderParagraphs(values.body) : "<p>Your story preview will appear here.</p>"}</div>
      `,
    });
  }

  function profileStoriesForFilter(user) {
    if (profileFilter === "liked")
      return data.stories.filter(
        (story) => story.likedBy.includes(user.id) && story.status !== "draft",
      );
    if (profileFilter === "drafts")
      return data.stories.filter(
        (story) => story.authorId === user.id && story.status === "draft",
      );
    return data.stories.filter(
      (story) => story.authorId === user.id && story.status !== "draft",
    );
  }

  function renderProfileStoryList(user) {
    const stories = profileStoriesForFilter(user);
    if (!stories.length) {
      const copy =
        profileFilter === "liked"
          ? "Stories you like will collect here."
          : profileFilter === "drafts"
            ? "You don't have any drafts yet."
            : "Your published chapters will appear here.";
      return `<div class="empty-state"><div class="empty-state-icon">${icon(profileFilter === "liked" ? "heart" : "book")}</div><h2>Nothing here yet</h2><p>${copy}</p>${profileFilter !== "liked" ? '<a class="button button-primary" href="#write/start">Start writing</a>' : ""}</div>`;
    }

    return `<ul class="story-list">
      ${stories
        .map((story) => {
          const level = getLevel(story);
          const parent = story.parentId ? storyById(story.parentId) : null;
          const parentLabel =
            parent?.status === "active" ? parent.title : "Unavailable chapter";
          const isOwner = story.authorId === user.id;
          const showPrivateMetadata =
            story.status === "active" || story.status === "draft" || isOwner;
          return `
          <li class="story-list-card" data-status="${story.status}">
            <span class="story-list-accent"></span>
            <div class="story-list-main">
              <div class="story-list-tags"><span class="status-badge ${story.status}">${formatStatus(story.status)}</span> <span class="level-tag">Level ${level}</span> <span class="genre-tag">${showPrivateMetadata ? escapeHTML(story.genre) : "Unavailable"}</span></div>
              <h3 style="margin:8px 0 0;font-family:var(--serif);font-size:1.25rem;letter-spacing:-.025em">${showPrivateMetadata ? escapeHTML(story.title) : story.status === "reported" ? "Reported chapter" : "Deleted chapter"}</h3>
              <p>${parent ? `Continues “${escapeHTML(parentLabel)}”` : "Root story"}${!isOwner && story.status === "active" ? ` · by ${renderAuthorLink(story.authorId)}` : ""}</p>
              <div class="story-list-meta">
                <span>${icon("heart")} ${story.likes} likes</span>
                <span>${icon("message")} ${commentCount(story.id)} comments</span>
                <span>${icon("branch")} ${childrenOf(story.id).length} continuations</span>
                <span>${icon("clock")} Updated ${escapeHTML(formatDate(story.updatedAt))}</span>
              </div>
            </div>
            <div class="story-list-actions">
              ${story.status !== "draft" ? `<button class="button button-secondary button-small" type="button" data-story-id="${story.id}">${icon("eye")} View</button>` : ""}
              ${isOwner && (story.status === "active" || story.status === "draft") ? `<a class="button button-secondary button-small" href="#edit/${story.id}">${icon("edit")} Edit</a>` : ""}
              ${isOwner && (story.status === "active" || story.status === "draft") ? `<button class="icon-button" type="button" data-delete-story="${story.id}" aria-label="Delete ${escapeHTML(story.title)}">${icon("trash")}</button>` : ""}
            </div>
          </li>
        `;
        })
        .join("")}
    </ul>`;
  }

  function renderProfile() {
    const user = currentUser();
    if (!user) {
      renderAuthWall(
        "Your stories live here.",
        "Sign in to manage your chapters, drafts, and liked stories.",
      );
      return;
    }
    const owned = data.stories.filter((story) => story.authorId === user.id);
    const published = owned.filter((story) => story.status !== "draft").length;
    const totalLikes = owned.reduce((sum, story) => sum + story.likes, 0);
    const totalBranches = owned.reduce(
      (sum, story) => sum + childrenOf(story.id).length,
      0,
    );
    const drafts = owned.filter((story) => story.status === "draft").length;

    main.innerHTML = `
      <div class="standard-page">
        <section class="page-hero profile-hero">
          <div class="page-hero-inner">
            <p class="page-eyebrow">Writer profile</p>
            <h1 class="page-title">Your corner of the story.</h1>
          </div>
        </section>
        <div class="page-content">
          <section class="profile-card" aria-label="Profile summary">
            ${avatar(user, "lg")}
            <div class="profile-info">
              <h2>${escapeHTML(user.name)}</h2>
              <p style="margin:2px 0 0;color:var(--muted);font-size:.84rem">${escapeHTML(user.handle)} · ${escapeHTML(user.bio || "")}</p>
              <span class="profile-role">${icon(user.role === "admin" ? "shield" : "user")} ${user.role === "admin" ? "Administrator" : "Member"}</span>
            </div>
            <a class="button button-primary" href="#write/start">${icon("plus")} New story</a>
            <div class="profile-stats">
              <div class="profile-stat"><strong>${published}</strong><span>Chapters</span></div>
              <div class="profile-stat"><strong>${totalLikes}</strong><span>Likes</span></div>
              <div class="profile-stat"><strong>${totalBranches}</strong><span>New branches</span></div>
            </div>
          </section>

          <div class="content-toolbar">
            <div class="tabs" role="tablist" aria-label="Profile stories">
              <button class="tab-button ${profileFilter === "stories" ? "active" : ""}" id="profile-tab-stories" type="button" role="tab" data-profile-filter="stories" aria-selected="${profileFilter === "stories"}" aria-controls="profile-story-list" tabindex="${profileFilter === "stories" ? "0" : "-1"}">My stories <span>${published}</span></button>
              <button class="tab-button ${profileFilter === "drafts" ? "active" : ""}" id="profile-tab-drafts" type="button" role="tab" data-profile-filter="drafts" aria-selected="${profileFilter === "drafts"}" aria-controls="profile-story-list" tabindex="${profileFilter === "drafts" ? "0" : "-1"}">Drafts <span>${drafts}</span></button>
              <button class="tab-button ${profileFilter === "liked" ? "active" : ""}" id="profile-tab-liked" type="button" role="tab" data-profile-filter="liked" aria-selected="${profileFilter === "liked"}" aria-controls="profile-story-list" tabindex="${profileFilter === "liked" ? "0" : "-1"}">Liked</button>
            </div>
            <div class="toolbar-actions">
              <button class="button button-secondary button-small" type="button" data-action="account-data">Account data</button>
              <a class="button button-primary button-small" href="#write/start">${icon("pen")} Write</a>
            </div>
          </div>
          <section id="profile-story-list" role="tabpanel" aria-labelledby="profile-tab-${profileFilter}" tabindex="0" aria-live="polite">${renderProfileStoryList(user)}</section>
        </div>
      </div>
    `;
  }

  async function loadPublicProfile(userId, append = false) {
    if (!append) {
      publicProfileView = { userId, payload: null, error: null, loading: false };
    }
    const view = publicProfileView;
    if (!view || view.userId !== userId || view.loading) return;
    const cursor = append ? view.payload?.nextCursor : null;
    if (append && !cursor) return;

    view.loading = true;
    view.error = null;
    renderPublicProfile(userId);
    const previousCount = view.payload?.stories.length || 0;
    const followAtStart = view.followResult;
    try {
      const payload = await callBackend("getPublicProfile", { userId, cursor });
      if (append) payload.stories = [...view.payload.stories, ...payload.stories];
      if (view.followResult !== followAtStart) Object.assign(payload, view.followResult);
      view.payload = payload;
    } catch (error) {
      view.error = error;
    } finally {
      view.loading = false;
      const route = getRoute();
      if (publicProfileView === view && route.name === "author" && route.userId === userId) {
        renderPublicProfile(userId);
        if (append) {
          const nextLink = view.error
            ? main.querySelector('[data-action="load-author-chapters"]')
            : main.querySelectorAll(".public-chapter-link")[previousCount];
          nextLink?.focus({ preventScroll: Boolean(view.error) });
        }
      }
    }
  }

  function renderPublicProfile(userId) {
    if (publicProfileView?.userId !== userId) {
      void loadPublicProfile(userId);
      return;
    }
    const { payload, error, loading } = publicProfileView;
    if (!payload) {
      main.innerHTML = error
        ? `<div class="empty-state"><h1>Writer profile unavailable</h1>
          <p>${escapeHTML(backendMessage(error))}</p>
          ${error.code === "not-found" ? "" : '<button class="button button-secondary" type="button" data-action="retry-author">Try again</button>'}
          <a class="back-link" href="${homeHref()}">Explore stories</a></div>`
        : '<div class="empty-state" role="status">Loading writer profile…</div>';
      return;
    }

    const { profile, stories, followersCount, isFollowing, nextCursor } = payload;
    const isOwnProfile = session.userId === profile.id;
    main.innerHTML = `
      <div class="standard-page">
        <section class="page-hero profile-hero" aria-labelledby="writer-title">
          <div class="page-hero-inner">
            <h1 class="page-title" id="writer-title">${escapeHTML(profile.name)}</h1>
          </div>
        </section>
        <div class="page-content">
          <section class="profile-card public-profile-card" aria-label="Writer introduction">
            ${avatar(profile, "lg")}
            <div class="profile-info">
              <p class="public-profile-handle">${escapeHTML(profile.handle)}</p>
              ${profile.bio ? `<p>${escapeHTML(profile.bio)}</p>` : ""}
              <p class="public-profile-followers" aria-live="polite">${followersCount.toLocaleString()} ${followersCount === 1 ? "follower" : "followers"}</p>
            </div>
            ${isOwnProfile
              ? '<a class="button button-secondary" href="#profile">Manage my stories</a>'
              : `<button class="button ${isFollowing ? "button-secondary" : "button-primary"}" type="button" data-action="toggle-follow">${isFollowing ? "Unfollow" : "Follow"}</button>`}
          </section>
          <section aria-labelledby="writer-chapters">
            <div class="content-toolbar"><h2 id="writer-chapters">Published chapters</h2></div>
            ${stories.length ? `<ul class="story-list" aria-busy="${loading}">
              ${stories.map((story) => `
                <li class="story-list-card public-chapter-card" data-status="active">
                  <span class="story-list-accent"></span>
                  <div class="story-list-main">
                    <div class="story-list-tags"><span class="level-tag">Level ${Number(story.level)}</span><span class="genre-tag">${escapeHTML(story.genre)}</span></div>
                    <h3><a class="public-chapter-link" href="${storyHref(story.id)}">${escapeHTML(story.title)}</a></h3>
                    ${story.deck ? `<p>${escapeHTML(story.deck)}</p>` : ""}
                    <div class="story-list-meta">
                      <span>${icon("clock")} <time datetime="${escapeHTML(story.createdAt)}">${escapeHTML(formatDate(story.createdAt))}</time></span>
                      <span>${icon("heart")} ${Number(story.likes || 0)} likes</span>
                      <span>${icon("message")} ${Number(story.commentCount || 0)} comments</span>
                    </div>
                  </div>
                </li>
              `).join("")}
            </ul>` : '<div class="empty-state"><p>This writer has no published chapters yet.</p></div>'}
            ${error ? `<p role="status">${escapeHTML(backendMessage(error, "More chapters could not be loaded."))}</p>` : ""}
            ${nextCursor ? `<button class="button button-secondary author-load-more" type="button" data-action="load-author-chapters" ${loading ? "disabled" : ""}>${loading ? "Loading…" : error ? "Try again" : "Load more chapters"}</button>` : ""}
          </section>
        </div>
      </div>
    `;
  }

  async function setAuthorFollow(userId, following) {
    const route = getRoute();
    if (route.name !== "author" || route.userId !== userId || !currentUser() || session.userId === userId) return;
    const viewer = session.userId;
    const result = await runMutation("setFollow", { userId, following }, { refresh: false });
    if (!result || session.userId !== viewer) return;
    const currentRoute = getRoute();
    if (currentRoute.name !== "author" || currentRoute.userId !== userId) return;
    if (publicProfileView?.userId === userId) {
      publicProfileView.followResult = result;
      if (publicProfileView.payload) {
        Object.assign(publicProfileView.payload, result);
        renderPublicProfile(userId);
        main.querySelector('[data-action="toggle-follow"]')?.focus({ preventScroll: true });
      }
    }
    showToast(result.isFollowing ? "Writer followed." : "Writer unfollowed.");
  }

  function confirmDeleteStory(storyId) {
    const story = storyById(storyId);
    const user = currentUser();
    if (
      !story ||
      !user ||
      story.authorId !== user.id ||
      !["active", "draft"].includes(story.status)
    )
      return;
    const isDraft = story.status === "draft";
    const descendants = descendantCount(story.id);
    openDialog({
      title: isDraft ? "Delete this draft?" : "Delete this chapter?",
      subtitle: isDraft
        ? "This unpublished draft will be removed permanently."
        : "Its place in the story tree will be preserved.",
      body: `
        <div class="confirm-illustration">${icon("trash")}</div>
        <p>${isDraft ? `Permanently remove <strong>“${escapeHTML(story.title)}”</strong>? It has never been published.` : `The public content of <strong>“${escapeHTML(story.title)}”</strong> and its comments will be removed.`}</p>
        ${!isDraft && descendants ? `<p><strong>${descendants} ${descendants === 1 ? "later chapter" : "later chapters"}</strong> will remain readable. A deleted placeholder will connect them to the earlier story.</p>` : ""}
      `,
      actions: `
        <button class="button button-secondary" type="button" data-action="close-dialog">${isDraft ? "Keep draft" : "Keep chapter"}</button>
        <button class="button button-danger" type="button" data-action="confirm-delete-story" data-story-id="${story.id}">${icon("trash")} ${isDraft ? "Delete draft" : "Delete chapter"}</button>
      `,
    });
  }

  async function deleteStory(storyId) {
    const story = storyById(storyId);
    const user = currentUser();
    if (
      !story ||
      !user ||
      story.authorId !== user.id ||
      !["active", "draft"].includes(story.status)
    )
      return;
    const wasDraft = story.status === "draft";
    const result = await runMutation("deleteStory", { storyId });
    if (!result) return;
    closeAppDialog();
    renderProfile();
    showToast(
      wasDraft
        ? "Draft permanently deleted."
        : "Chapter deleted. Its branch connection was preserved.",
    );
  }

  function openAccountDataDialog() {
    openDialog({
      title: "Account data",
      subtitle: "Your story tree relationships are preserved if you leave.",
      body: `
        <p>Deleting your account removes the public content of every story you authored, all comments beneath those stories, and your profile information.</p>
        <p>Descendant stories written by other members remain available, connected through deleted placeholders.</p>
        <p>You may need to confirm your identity again. Account deletion is permanent.</p>
      `,
      actions: `
        <button class="button button-secondary" type="button" data-action="close-dialog">Cancel</button>
        <button class="button button-danger" type="button" data-action="delete-account">Delete my account</button>
      `,
    });
  }

  async function deleteAccountData() {
    const user = currentUser();
    if (!user) return;
    if (mutationInFlight) return;
    setMutationBusy(true);
    let result;
    try {
      if (isEmailSession(user.id)) {
        const account = await refreshSession();
        if (account?.uid !== user.id || account.provider !== "email") {
          throw new BranchlineBackendError("unauthenticated", "Sign in again before deleting your account.");
        }
        if (!account.recentAuth) {
          await requestEmailLink({ mode: "reauth" }, user.id);
          openDialog({
            title: "Check your email",
            body: "<p>Open the verification link in this same browser within 15 minutes. After confirming your email, return to Account data to delete your account.</p>",
          });
          setMutationBusy(false);
          return;
        }
      } else {
        await reauthenticateSession(user.id);
      }
      result = await callBackend(
        "deleteAccount",
        {},
        { expectedUser: user.id },
      );
    } catch (error) {
      await recoverExpiredSession(error, user.id);
      showToast(
        backendMessage(
          error,
          "Branchline could not confirm and delete your account.",
        ),
        "info",
      );
      setMutationBusy(false);
      return;
    }
    forgetSession();
    setMutationBusy(false);
    setSession(null);
    data = emptyData();
    backendReady = false;
    backendLoading = true;
    closeAppDialog();
    renderBackendState();
    const refreshed = await refreshSharedData({ render: false });
    if (!refreshed) return;
    routeTo(homeHref());
    showToast(
      `Account deleted. ${result.preservedStoryNodes || 0} published story connections remain.`,
    );
  }

  function notificationLabel(notification) {
    if (notification.type === "follow") return "started following you";
    if (notification.type === "continuation") return "continued your chapter";
    if (notification.type === "reply") return "replied to your comment";
    if (notification.type === "comment") return "commented on your chapter";
    if (notification.type === "comment_like") return "liked your comment";
    return "liked your chapter";
  }

  function filteredNotifications() {
    const notifications = notificationsForUser();
    if (inboxFilter === "all") return notifications;
    if (inboxFilter === "unread")
      return notifications.filter((item) => !item.read);
    if (inboxFilter === "like")
      return notifications.filter(
        (item) => item.type === "like" || item.type === "comment_like",
      );
    return notifications.filter((item) => item.type === inboxFilter);
  }

  function renderNotificationList() {
    const items = filteredNotifications();
    if (!items.length)
      return `<div class="empty-state"><div class="empty-state-icon">${icon("bell")}</div><h2>You're all caught up</h2><p>No notifications match this filter.</p></div>`;
    return `<ul class="notification-list">
      ${items
        .map((notification) => {
          const actor = userById(notification.actorId);
          const story = storyById(notification.storyId);
          const storyIsAvailable = story?.status === "active";
          const isFollow = notification.type === "follow";
          const href = isFollow
            ? authorProfileHref(notification.actorId)
            : notification.storyId && storyHref(notification.storyId);
          const actorName = `<strong>${escapeHTML(actor.name)}</strong>`;
          const description = `${notificationLabel(notification)}${story ? ` in <strong>“${storyIsAvailable ? escapeHTML(story.title) : "an unavailable chapter"}”</strong>` : ""}`;
          const targetText = isFollow ? `${actorName} ${description}` : description;
          const target = href
            ? `<a class="notification-link profile-link-card-control" href="${href}" data-notification-id="${notification.id}">${targetText}</a>`
            : targetText;
          return `
          <li class="notification-item profile-link-card ${notification.read ? "" : "unread"}">
            ${avatar(actor)}
            <div class="notification-copy">
              <p>${isFollow ? "" : `${renderAuthorLink(notification.actorId, actorName)} `}${target}.</p>
              ${notification.quote && storyIsAvailable ? `<p class="notification-quote">“${escapeHTML(notification.quote)}”</p>` : ""}
            </div>
            <span class="notification-time">${escapeHTML(formatDate(notification.createdAt))}</span>
          </li>
        `;
        })
        .join("")}
    </ul>`;
  }

  function renderInbox() {
    const user = currentUser();
    if (!user) {
      renderAuthWall(
        "Your inbox is waiting.",
        "Sign in to see replies, new continuations, comments, likes, and follows.",
      );
      return;
    }
    const userNotifications = notificationsForUser(user.id);
    const counts = {
      all: userNotifications.length,
      unread: data.unreadCount,
      continuation: userNotifications.filter(
        (item) => item.type === "continuation",
      ).length,
      reply: userNotifications.filter((item) => item.type === "reply").length,
      like: userNotifications.filter(
        (item) => item.type === "like" || item.type === "comment_like",
      ).length,
      follow: userNotifications.filter((item) => item.type === "follow").length,
    };
    const filterButton = (id, label) =>
      `<button class="inbox-filter ${inboxFilter === id ? "active" : ""}" type="button" data-inbox-filter="${id}" aria-pressed="${inboxFilter === id}"><span>${label}</span><span>${counts[id]}</span></button>`;
    main.innerHTML = `
      <div class="standard-page">
        <section class="page-hero">
          <div class="page-hero-inner page-hero-row">
            <div><p class="page-eyebrow">Your conversations</p><h1 class="page-title">Inbox</h1><p class="page-subtitle">New branches, thoughtful replies, and signs that your stories found someone.</p></div>
            <button class="button button-secondary" type="button" data-action="mark-all-read">${icon("check")} Mark all read</button>
          </div>
        </section>
        <div class="page-content">
          <div class="inbox-layout">
            <aside class="inbox-sidebar" aria-label="Inbox filters">
              ${filterButton("all", "All activity")}
              ${filterButton("unread", "Unread")}
              ${filterButton("continuation", "Continuations")}
              ${filterButton("reply", "Replies")}
              ${filterButton("like", "Likes")}
              ${filterButton("follow", "Follows")}
            </aside>
            <section class="inbox-main">
              <div class="inbox-main-header"><h2>${{ all: "All activity", unread: "Unread", continuation: "Continuations", reply: "Replies", like: "Likes", follow: "Follows" }[inboxFilter] || "Activity"}</h2><span class="status-badge active">${filteredNotifications().length} items</span></div>
              <div id="notification-list">${renderNotificationList()}</div>
            </section>
          </div>
        </div>
      </div>
    `;
    if (counts.unread && !inboxReadUpdateInFlight && !inboxRefreshInFlight) {
      inboxReadUpdateInFlight = true;
      queueMicrotask(async () => {
        const result = await runMutation("markNotificationsRead");
        inboxReadUpdateInFlight = false;
        if (!result || getRoute().name !== "inbox") return;
        renderHeader(getRoute());
        renderInbox();
      });
    }
  }

  async function refreshInboxForVisit() {
    const viewerId = currentUser()?.id;
    if (!viewerId || inboxRefreshInFlight || mutationInFlight) return;
    inboxRefreshInFlight = true;
    try {
      await refreshSharedData({ render: false });
    } finally {
      inboxRefreshInFlight = false;
      if (getRoute().name === "inbox" && backendReady) renderApp();
    }
  }

  async function openNotification(notificationId, href) {
    const user = currentUser();
    const notification = data.notifications.find(
      (item) => item.id === notificationId && item.recipientId === user?.id,
    );
    if (!notification) return;
    routeTo(href);
    if (notification.read || inboxReadUpdateInFlight) return;
    const result = await runMutation("markNotificationsRead", {
      notificationIds: [notificationId],
    });
    if (result) renderHeader(getRoute());
  }

  async function markAllNotificationsRead() {
    const result = await runMutation("markNotificationsRead");
    if (!result) return;
    renderInbox();
    renderHeader(getRoute());
    showToast(
      result.updated
        ? "Everything is marked as read."
        : "You have no unread notifications.",
    );
  }

  function adminFilteredStories() {
    const query = (document.getElementById("admin-search")?.value || "")
      .trim()
      .toLowerCase();
    const status =
      document.getElementById("admin-status-filter")?.value || "all";
    return data.stories.filter((story) => {
      const author = userById(story.authorId);
      const matchesStatus = status === "all" || story.status === status;
      const matchesQuery =
        !query ||
        story.title.toLowerCase().includes(query) ||
        author.name.toLowerCase().includes(query) ||
        story.id.toLowerCase().includes(query);
      return matchesStatus && matchesQuery;
    });
  }

  function renderAdminList() {
    const stories = adminFilteredStories();
    if (!stories.length)
      return `<div class="empty-state"><div class="empty-state-icon">${icon("search")}</div><h2>No matching chapters</h2><p>Try a different title, author, ID, or status.</p></div>`;
    return `<ul class="admin-list">
      ${stories
        .map((story) => {
          const author = userById(story.authorId);
          const restorable =
            (story.status === "reported" || story.status === "deleted") &&
            story.deletionSource !== "account";
          return `
          <li class="admin-row">
            <div class="admin-story-cell"><strong>${escapeHTML(story.title)}</strong><span>${story.id} · Level ${getLevel(story)} · Updated ${escapeHTML(formatDate(story.updatedAt))}</span></div>
            ${renderAuthorLink(story.authorId, `${avatar(author, "sm")}<span>${escapeHTML(author.name)}</span>`, "admin-author")}
            <span class="status-badge ${story.status}">${formatStatus(story.status)}</span>
            <span class="report-count" aria-label="${story.reportCount} reports">${story.reportCount}</span>
            <div class="admin-actions">
              <button class="button button-secondary button-small" type="button" data-admin-inspect="${story.id}">${icon("eye")} Inspect</button>
              ${restorable ? `<button class="button button-primary button-small" type="button" data-admin-restore="${story.id}">${icon("refresh")} Restore</button>` : story.deletionSource === "account" ? `<span class="status-badge deleted">Permanently erased</span>` : story.status === "active" ? `<button class="icon-button" type="button" data-admin-hide="${story.id}" aria-label="Hide ${escapeHTML(story.title)}">${icon("flag")}</button>` : ""}
            </div>
          </li>
        `;
        })
        .join("")}
    </ul>`;
  }

  function renderAdmin() {
    const user = currentUser();
    if (!user) {
      renderAuthWall(
        "Administrator access",
        "Sign in with the administrator account to review reports and restore chapters.",
      );
      return;
    }
    if (user.role !== "admin") {
      main.innerHTML = `<div class="auth-wall"><div class="auth-wall-card"><div class="auth-mark">${icon("lock")}</div><h1>Administrator access only</h1><p>Your account does not have permission to open moderation tools.</p><a class="button button-primary" href="${homeHref()}">Return to stories</a></div></div>`;
      return;
    }

    const activeCount = data.stories.filter(
      (story) => story.status === "active",
    ).length;
    const reportedCount = data.stories.filter(
      (story) => story.status === "reported",
    ).length;
    const deletedCount = data.stories.filter(
      (story) => story.status === "deleted",
    ).length;
    const totalReports = data.stories.reduce(
      (sum, story) => sum + story.reportCount,
      0,
    );

    main.innerHTML = `
      <div class="standard-page">
        <section class="page-hero">
          <div class="page-hero-inner page-hero-row">
            <div><p class="page-eyebrow">Administrator workspace</p><h1 class="page-title">Story moderation</h1><p class="page-subtitle">Review community reports, inspect hidden content, and restore chapters without breaking their story trees.</p></div>
            <span class="status-badge active">${icon("shield")} Admin access</span>
          </div>
        </section>
        <div class="page-content">
          <section class="admin-summary-grid" aria-label="Moderation summary">
            <div class="summary-card"><div class="summary-card-label"><span>Active chapters</span><span class="summary-card-icon">${icon("book")}</span></div><strong>${activeCount}</strong></div>
            <div class="summary-card"><div class="summary-card-label"><span>Under review</span><span class="summary-card-icon alert">${icon("flag")}</span></div><strong>${reportedCount}</strong></div>
            <div class="summary-card"><div class="summary-card-label"><span>Deleted</span><span class="summary-card-icon">${icon("trash")}</span></div><strong>${deletedCount}</strong></div>
            <div class="summary-card"><div class="summary-card-label"><span>Total reports</span><span class="summary-card-icon alert">${icon("alert")}</span></div><strong>${totalReports}</strong></div>
          </section>

          <section class="admin-panel">
            <div class="admin-toolbar">
              <div class="search-field">${icon("search")}<label class="sr-only" for="admin-search">Search chapters</label><input id="admin-search" type="search" placeholder="Search title, author, or story ID…"></div>
              <label class="sr-only" for="admin-status-filter">Filter by status</label>
              <select class="select-input" id="admin-status-filter">
                <option value="all">All statuses</option>
                <option value="reported">Under review</option>
                <option value="deleted">Deleted</option>
                <option value="active">Active</option>
                <option value="draft">Drafts</option>
              </select>
            </div>
            <div class="admin-list-header"><span>Chapter</span><span>Author</span><span>Status</span><span>Reports</span><span style="text-align:right">Actions</span></div>
            <div id="admin-list-body">${renderAdminList()}</div>
          </section>
          <p class="audit-note">${icon("info")} Restoring or hiding a chapter is recorded in the moderation audit log. Public readers never see report totals or hidden content.</p>
        </div>
      </div>
    `;
  }

  function inspectStory(storyId) {
    const story = storyById(storyId);
    if (!story || currentUser()?.role !== "admin") return;
    const restorable =
      (story.status === "reported" || story.status === "deleted") &&
      story.deletionSource !== "account";
    openDialog({
      title: "Inspect chapter",
      subtitle: `${story.id} · ${formatStatus(story.status)}`,
      wide: true,
      body: `
        <div class="inspection-story"><h3>${escapeHTML(story.title)}</h3><p>${escapeHTML(story.body || (story.deletionSource === "account" ? "Content permanently erased with the author's account." : "No content available."))}</p></div>
        <div class="metadata-grid">
          <div class="metadata-item"><span>Author</span><strong>${renderAuthorLink(story.authorId)}</strong></div>
          <div class="metadata-item"><span>Reports</span><strong>${story.reportCount} distinct reports</strong></div>
          <div class="metadata-item"><span>Tree position</span><strong>Level ${getLevel(story)} · ${childrenOf(story.id).length} direct children</strong></div>
          <div class="metadata-item"><span>Last updated</span><strong>${escapeHTML(formatDate(story.updatedAt))}</strong></div>
        </div>
      `,
      actions: `
        <button class="button button-secondary" type="button" data-story-id="${story.id}" data-action="view-from-admin">View in tree</button>
        ${restorable ? `<button class="button button-primary" type="button" data-admin-restore="${story.id}">${icon("refresh")} Restore chapter</button>` : story.status === "active" ? `<button class="button button-danger" type="button" data-admin-hide="${story.id}">${icon("flag")} Hide chapter</button>` : ""}
      `,
    });
  }

  async function restoreStory(storyId) {
    const story = storyById(storyId);
    if (
      !story ||
      currentUser()?.role !== "admin" ||
      !["reported", "deleted"].includes(story.status)
    )
      return;
    if (story.deletionSource === "account") {
      showToast("Account-erased content cannot be restored.", "info");
      return;
    }
    const title = story.title;
    const result = await runMutation("moderateStory", {
      storyId,
      action: "restore",
    });
    if (!result) return;
    closeAppDialog();
    renderApp();
    showToast(`“${title}” was restored.`);
  }

  function confirmAdminHide(storyId) {
    const story = storyById(storyId);
    if (!story || currentUser()?.role !== "admin" || story.status !== "active")
      return;
    openDialog({
      title: "Hide this chapter?",
      subtitle: "Its descendants will remain accessible through a placeholder.",
      body: `<p>Hide <strong>“${escapeHTML(story.title)}”</strong> from public view and mark it as under review?</p>`,
      actions: `<button class="button button-secondary" type="button" data-action="close-dialog">Cancel</button><button class="button button-danger" type="button" data-action="confirm-admin-hide" data-story-id="${story.id}">${icon("flag")} Hide chapter</button>`,
    });
  }

  async function adminHide(storyId) {
    const story = storyById(storyId);
    if (!story || currentUser()?.role !== "admin" || story.status !== "active")
      return;
    const result = await runMutation("moderateStory", {
      storyId,
      action: "hide",
    });
    if (!result) return;
    closeAppDialog();
    renderApp();
    showToast("Chapter hidden for review; the branch is still connected.");
  }

  function renderSearchResults(query = "") {
    const list = document.getElementById("search-results");
    if (!list) return;
    const normalized = query.trim().toLowerCase();
    const matches = data.stories
      .filter((story) => story.status !== "draft")
      .filter((story) => {
        if (!normalized) return true;
        if (story.status !== "active")
          return ["unavailable", "reported", "deleted", "chapter"].some(
            (term) => term.includes(normalized),
          );
        return (
          story.title.toLowerCase().includes(normalized) ||
          story.genre.toLowerCase().includes(normalized) ||
          userById(story.authorId).name.toLowerCase().includes(normalized)
        );
      })
      .slice(0, 7);
    list.innerHTML = matches.length
      ? matches
          .map(
            (story) => `
      <li class="search-result-button profile-link-card">
        <div class="search-result-copy"><strong><button class="profile-link-card-control" type="button" data-story-id="${story.id}">${escapeHTML(story.status === "active" ? story.title : story.status === "reported" ? "Reported chapter" : "Deleted chapter")}</button></strong><span>${story.status === "active" ? `${renderAuthorLink(story.authorId)} · ${escapeHTML(story.genre)}` : "Content unavailable · branch preserved"}</span></div>
        <span class="level-tag">Level ${getLevel(story)}</span>
      </li>
    `,
          )
          .join("")
      : `<li class="empty-comments" style="padding:35px 15px">No stories found.</li>`;
  }

  function openSearch() {
    openDialog({
      title: "Find a story",
      subtitle: "Search by title, writer, or genre.",
      body: `
        <div class="search-field">${icon("search")}<label class="sr-only" for="global-search">Search stories</label><input id="global-search" type="search" placeholder="Try “lighthouse” or “mystery”…" autocomplete="off"></div>
        <ul class="search-results" id="search-results"></ul>
      `,
      onReady: () => {
        renderSearchResults();
        document.getElementById("global-search")?.focus();
      },
    });
  }

  async function signOut() {
    if (mutationInFlight) return;
    const previousUserId = session.userId;
    setMutationBusy(true);
    try {
      await signOutSession(previousUserId);
      setSession(null);
      suspendedEditor = null;
      closeAppDialog();
      const refreshed = await refreshSharedData({ render: false });
      if (!refreshed) {
        backendReady = false;
        renderBackendState();
        return;
      }
      routeTo(homeHref());
      renderApp();
      showToast("Signed out. You can keep reading as a guest.");
    } catch (error) {
      await recoverExpiredSession(error, previousUserId);
      showToast(
        backendMessage(error, "Branchline could not sign you out. Try again."),
        "info",
      );
    } finally {
      setMutationBusy(false);
    }
  }

  document.addEventListener("click", (event) => {
    const oauth = event.target.closest("[data-oauth]");
    if (oauth) {
      event.preventDefault();
      signIn(oauth.dataset.oauth);
      return;
    }

    const storyNav = event.target.closest("[data-story-nav]");
    if (storyNav) {
      event.preventDefault();
      if (!storyNav.disabled) navigateStory(storyNav.dataset.storyNav);
      return;
    }

    const branchChoice = event.target.closest("[data-choose-branch]");
    if (branchChoice) {
      event.preventDefault();
      closeAppDialog();
      routeTo(`story/${branchChoice.dataset.chooseBranch}`);
      return;
    }

    const selectedChild = event.target.closest("[data-select-child]");
    if (selectedChild) {
      event.preventDefault();
      routeTo(`story/${selectedChild.dataset.selectChild}`);
      return;
    }

    const commentLike = event.target.closest("[data-comment-like]");
    if (commentLike) {
      event.preventDefault();
      toggleCommentLike(commentLike.dataset.commentLike);
      return;
    }

    const commentReply = event.target.closest("[data-comment-reply]");
    if (commentReply) {
      event.preventDefault();
      beginReply(commentReply.dataset.commentReply);
      return;
    }

    const toggleReplies = event.target.closest("[data-toggle-replies]");
    if (toggleReplies) {
      event.preventDefault();
      const uiState = captureCommentsUi();
      const id = toggleReplies.dataset.toggleReplies;
      if (expandedReplyThreads.has(id)) expandedReplyThreads.delete(id);
      else expandedReplyThreads.add(id);
      refreshComments();
      restoreCommentsUi(uiState);
      return;
    }

    const profileTab = event.target.closest("[data-profile-filter]");
    if (profileTab) {
      event.preventDefault();
      profileFilter = profileTab.dataset.profileFilter;
      renderProfile();
      requestAnimationFrame(() =>
        document.getElementById(`profile-tab-${profileFilter}`)?.focus(),
      );
      return;
    }

    const inboxTab = event.target.closest("[data-inbox-filter]");
    if (inboxTab) {
      event.preventDefault();
      inboxFilter = inboxTab.dataset.inboxFilter;
      renderInbox();
      return;
    }

    const notification = event.target.closest("a[data-notification-id]");
    if (notification) {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      event.preventDefault();
      openNotification(notification.dataset.notificationId, notification.hash);
      return;
    }

    const deleteButton = event.target.closest("[data-delete-story]");
    if (deleteButton) {
      event.preventDefault();
      confirmDeleteStory(deleteButton.dataset.deleteStory);
      return;
    }

    const inspectButton = event.target.closest("[data-admin-inspect]");
    if (inspectButton) {
      event.preventDefault();
      inspectStory(inspectButton.dataset.adminInspect);
      return;
    }

    const restoreButton = event.target.closest("[data-admin-restore]");
    if (restoreButton) {
      event.preventDefault();
      restoreStory(restoreButton.dataset.adminRestore);
      return;
    }

    const hideButton = event.target.closest("[data-admin-hide]");
    if (hideButton) {
      event.preventDefault();
      confirmAdminHide(hideButton.dataset.adminHide);
      return;
    }

    const actionTarget = event.target.closest("[data-action]");
    if (actionTarget) {
      const action = actionTarget.dataset.action;
      const storyId = actionTarget.dataset.storyId;
      if (!(action === "close-dialog" && actionTarget.tagName === "A"))
        event.preventDefault();
      switch (action) {
        case "sign-in":
          openAuthModal();
          break;
        case "sign-up":
          openAuthModal("", null, { mode: "signup" });
          break;
        case "auth-switch":
          if (!mutationInFlight) {
            const email = document.getElementById("sign-in-email")?.value;
            openAuthModal("", pendingAuthAction, { mode: actionTarget.dataset.mode, email });
          }
          break;
        case "sign-in-route":
          openAuthModal("Sign in to open this member page.");
          break;
        case "verify-email":
          confirmEmailVerification();
          break;
        case "user-menu":
          openUserMenu();
          break;
        case "open-inbox":
          routeTo("inbox");
          break;
        case "toggle-follow": {
          const view = publicProfileView;
          if (view?.payload) {
            const following = !view.payload.isFollowing;
            requireAuth(
              () => setAuthorFollow(view.userId, following),
              "Sign in to follow this writer.",
            );
          }
          break;
        }
        case "load-author-chapters":
          if (getRoute().name === "author") void loadPublicProfile(getRoute().userId, true);
          break;
        case "retry-author":
          if (getRoute().name === "author") void loadPublicProfile(getRoute().userId);
          break;
        case "search":
          openSearch();
          break;
        case "close-dialog":
          closeAppDialog();
          break;
        case "sign-out":
          signOut();
          break;
        case "retry-backend":
          bootBackend();
          break;
        case "about":
          openInfoDialog("about");
          break;
        case "community-guidelines":
          openInfoDialog("guidelines");
          break;
        case "start-story":
          requireAuth(
            () => routeTo("write/start"),
            "Sign in to start a new story.",
          );
          break;
        case "continue-story":
          requireAuth(
            () => routeTo(`write/continue/${storyId}`),
            "Sign in to continue this story.",
          );
          break;
        case "like-story":
          requireAuth(
            () => toggleStoryLike(storyId),
            "Sign in to like this chapter.",
          );
          break;
        case "open-comments":
          openComments(storyId);
          break;
        case "load-more-comments":
          loadStoryComments(storyId);
          break;
        case "share-story":
          openShareDialog(storyId);
          break;
        case "report-story":
          requireAuth(
            () => openReportDialog(storyId),
            "Sign in before reporting a chapter.",
          );
          break;
        case "confirm-report":
          confirmReport(storyId);
          break;
        case "pick-branch":
          openBranchPicker(storyId);
          break;
        case "copy-share-link":
          copyShareLink();
          break;
        case "native-share": {
          nativeShare(storyId);
          break;
        }
        case "close-comments":
          closeComments();
          break;
        case "comment-sign-in": {
          const returnStoryId = activeCommentsStoryId;
          if (commentsDialog.open) commentsDialog.close();
          document.body.classList.remove("dialog-open");
          openAuthModal("Sign in to join this conversation.", () =>
            openComments(returnStoryId),
          );
          break;
        }
        case "save-draft":
          saveStoryFromEditor(true);
          break;
        case "preview-draft":
          previewDraft();
          break;
        case "account-data":
          openAccountDataDialog();
          break;
        case "confirm-delete-story":
          deleteStory(storyId);
          break;
        case "delete-account":
          deleteAccountData();
          break;
        case "mark-all-read":
          markAllNotificationsRead();
          break;
        case "view-from-admin":
          closeAppDialog();
          routeTo(`story/${storyId}`);
          break;
        case "confirm-admin-hide":
          adminHide(storyId);
          break;
        default:
          break;
      }
      return;
    }

    const storyTarget = event.target.closest("button[data-story-id]:not([data-action])");
    if (storyTarget) {
      event.preventDefault();
      closeAppDialog();
      routeTo(`story/${storyTarget.dataset.storyId}`);
    }
  });

  document.addEventListener("submit", (event) => {
    if (event.target.id === "email-sign-in-form") {
      event.preventDefault();
      sendEmailSignIn(event.target);
      return;
    }
    if (event.target.id === "story-editor") {
      event.preventDefault();
      saveStoryFromEditor(false);
      return;
    }
    if (event.target.id === "comment-form") {
      event.preventDefault();
      addComment(
        activeCommentsStoryId,
        new FormData(event.target).get("comment") || "",
      );
      return;
    }
    if (event.target.matches(".inline-reply-form")) {
      event.preventDefault();
      addReply(
        event.target.dataset.rootCommentId,
        event.target.dataset.replyToId,
        new FormData(event.target).get("reply") || "",
      );
    }
  });

  document.addEventListener("input", (event) => {
    if (event.target.id === "comment-text" && activeCommentsStoryId) {
      commentDraftByStory.set(activeCommentsStoryId, event.target.value);
    }
    const replyForm = event.target.closest?.(".inline-reply-form");
    if (replyForm && event.target.matches("textarea")) {
      replyDraftByComment.set(replyForm.dataset.replyToId, event.target.value);
    }
    if (event.target.id === "global-search") {
      renderSearchResults(event.target.value);
      return;
    }
    if (event.target.id === "admin-search") {
      const list = document.getElementById("admin-list-body");
      if (list) list.innerHTML = renderAdminList();
      return;
    }
    if (event.target.id === "story-title-input") {
      const count = document.getElementById("title-count");
      if (count) count.textContent = `${event.target.value.length}/80`;
    }
    if (event.target.id === "story-deck-input") {
      const count = document.getElementById("deck-count");
      if (count) count.textContent = `${event.target.value.length}/140`;
    }
    if (event.target.id === "story-body-input") {
      const count = document.getElementById("word-count");
      if (count) count.textContent = `${wordCount(event.target.value)} words`;
    }
    if (event.target.closest("#story-editor")) {
      const state = document.getElementById("save-state");
      if (state)
        state.innerHTML =
          '<span class="save-state-dot" style="background:#d29654"></span>Unsaved changes';
    }
  });

  document.addEventListener("change", (event) => {
    if (event.target.id === "admin-status-filter") {
      const list = document.getElementById("admin-list-body");
      if (list) list.innerHTML = renderAdminList();
    }
  });

  document.addEventListener("keydown", (event) => {
    const activeProfileTab = event.target.closest?.(
      '[role="tab"][data-profile-filter]',
    );
    if (
      activeProfileTab &&
      ["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)
    ) {
      event.preventDefault();
      const filters = ["stories", "drafts", "liked"];
      const currentIndex = filters.indexOf(
        activeProfileTab.dataset.profileFilter,
      );
      let nextIndex = currentIndex;
      if (event.key === "ArrowLeft")
        nextIndex = (currentIndex - 1 + filters.length) % filters.length;
      if (event.key === "ArrowRight")
        nextIndex = (currentIndex + 1) % filters.length;
      if (event.key === "Home") nextIndex = 0;
      if (event.key === "End") nextIndex = filters.length - 1;
      profileFilter = filters[nextIndex];
      renderProfile();
      requestAnimationFrame(() =>
        document.getElementById(`profile-tab-${profileFilter}`)?.focus(),
      );
      return;
    }

    if (getRoute().name !== "reader" || appDialog.open || commentsDialog.open)
      return;
    if (event.target.matches("input, textarea, select, button, a")) return;
    const card = document.getElementById("story-card");
    if (
      !card ||
      (document.activeElement !== document.body &&
        document.activeElement !== card)
    )
      return;
    const directions = {
      ArrowLeft: "left",
      ArrowRight: "right",
      ArrowUp: "up",
      ArrowDown: "down",
    };
    if (directions[event.key]) {
      event.preventDefault();
      navigateStory(directions[event.key]);
    }
  });

  appDialog.addEventListener("cancel", () => {
    appDialog.classList.remove("wide-dialog");
    if (!commentsDialog.open) document.body.classList.remove("dialog-open");
  });

  appDialog.addEventListener("close", () => {
    appDialog.classList.remove("wide-dialog");
    if (!commentsDialog.open) document.body.classList.remove("dialog-open");
  });

  commentsDialog.addEventListener("cancel", () => {
    activeCommentsStoryId = null;
    replyTargetId = null;
    if (!appDialog.open) document.body.classList.remove("dialog-open");
  });

  commentsDialog.addEventListener("close", () => {
    commentsDialog.replaceChildren();
    activeCommentsStoryId = null;
    replyTargetId = null;
    if (!appDialog.open) document.body.classList.remove("dialog-open");
  });

  window.addEventListener("hashchange", () => {
    captureEmailVerificationLink();
    if (commentsDialog.open) closeComments();
    if (appDialog.open) closeAppDialog();
    if (getRoute().name === "inbox" && backendReady) void refreshInboxForVisit();
    renderApp();
    window.scrollTo({ top: 0, behavior: "instant" });
    requestAnimationFrame(() => {
      const focusTarget =
        getRoute().name === "reader"
          ? document.getElementById("story-card")
          : main;
      focusTarget?.focus({ preventScroll: true });
    });
  });

  if (!location.hash) history.replaceState(null, "", "#story");
  captureEmailVerificationLink();
  bootBackend();
})();
