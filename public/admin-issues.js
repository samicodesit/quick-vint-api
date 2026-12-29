(function (root) {
  "use strict";
  const escape = (value) =>
    String(value ?? "").replace(
      /[&<>"']/g,
      (char) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[char],
    );
  const date = (value) =>
    value ? new Date(value).toLocaleString() : "Unknown";
  const uuid = /^[a-f\d-]{36}$/i;
  const duration = (value) =>
    Number.isFinite(value) && value >= 0
      ? `${(value / 1000).toFixed(1)} s`
      : "Not recorded";
  const number = (value) =>
    Number.isInteger(value) && value >= 0 ? String(value) : "?";
  function batchView(batch) {
    const done = batch.completion;
    const reasons = {
      HOST_PHOTO_CONFIRMATION_TIMEOUT: "Photo confirmation timed out",
      HOST_PHOTO_FORM_ERROR: "Vinted showed a photo upload error",
    };
    const triggers = {
      user_resume: "User clicked Resume",
      automatic_worker_reattach: "Automatic worker reconnection",
    };
    return `<section class="card" data-batch-report style="padding:16px;margin:12px 0;overflow-wrap:anywhere">
      <h3>${done ? `${number(done.completedCount)}/${number(done.total)} drafts ready for review` : "Batch recovery not verified"}</h3>
      <p>Batch ${escape(batch.batchId)}${done ? `<br>Ready: ${escape(date(done.occurredAt))}` : ""}</p>
      ${done ? `<p>Total elapsed: ${escape(duration(done.recoveryAgeMs))}<br>Running, including waits: ${escape(done.timingComplete ? duration(done.activeDurationMs) : "Not recorded")}<br>Paused: ${escape(done.timingComplete ? duration(done.pauseDurationMs) : "Not recorded")}<br>Recovery action: ${escape(triggers[done.resumeTrigger] || (done.timingComplete && done.pauseCount === 0 ? "No Resume action needed" : "Not recorded"))}<br>Resume actions: ${number(done.resumeCount)} · Automatic worker reconnections: ${number(done.automaticRecoveryCount ?? (done.timingComplete ? 0 : undefined))}</p>` : ""}
      ${(batch.pauses || [])
        .map(
          (
            pause,
          ) => `<article style="margin-top:12px"><strong>${escape(reasons[pause.errorCode] || pause.message || "Batch paused; detailed cause not recorded")}</strong>
        <p>${escape(date(pause.occurredAt))} · Item ${number(pause.itemIndex)} · ${number(pause.completedCount)}/${number(pause.total)} ready<br>
        ${pause.phase || Number.isFinite(pause.durationMs) || Number.isFinite(pause.itemDurationMs) ? `Stage: ${escape(String(pause.phase || "not recorded").replace(/_/g, " "))} · Stage duration: ${escape(duration(pause.durationMs))} · Item duration: ${escape(duration(pause.itemDurationMs))}<br>` : ""}
        ${
          Number.isInteger(pause.expectedPhotoCount)
            ? `Photos confirmed: ${number(pause.confirmedPhotoCount)}/${number(pause.expectedPhotoCount)}<br>
        Image elements: ${number(pause.visiblePhotoCount)} · Loading: ${number(pause.pendingCount)} · Failed to load: ${number(pause.failedPhotoCount)} · Local previews: ${number(pause.previewPhotoCount)} · Duplicate confirmations: ${number(pause.duplicatePhotoCount)} · Unrecognized: ${number(pause.unrecognizedPhotoCount)}<br>
        Tab: ${pause.documentVisible === true ? "visible" : pause.documentVisible === false ? "hidden" : "not recorded"} · Browser connection: ${pause.navigatorOnline === true ? "reported online" : pause.navigatorOnline === false ? "reported offline" : "not recorded"}`
            : "Photo confirmation detail not recorded by this client."
        }</p></article>`,
        )
        .join("")}
      ${!batch.evidenceAvailable ? "<p>Batch history was not recorded or has expired.</p>" : batch.incomplete ? "<p>Some events are missing. Recovery cannot be fully verified.</p>" : ""}
      ${done ? "<p>Draft preparation confirmed. Publication is not verified.</p>" : ""}
    </section>`;
  }
  function summary(issue, includeButton = true) {
    const occurrences = Number(issue.occurrences) || 0;
    const context = [issue.stage, issue.release, issue.market]
      .filter((x) => x && x !== "unknown")
      .map(escape);
    return `<article class="issue-line">
      <div><strong>${escape(String(issue.event).replace(/_/g, " "))}</strong>
      <small>${[...context, escape(date(issue.last_seen)), occurrences + (occurrences === 1 ? " occurrence" : " occurrences")].join(" · ")}</small></div>
      <div class="account-actions"><span class="badge ${issue.severity === "blocking" ? "badge-danger" : "badge-neutral"}">${escape(issue.severity)}</span>${escape(issue.status)}
      ${includeButton ? `<button class="btn-secondary" data-issue-id="${escape(issue.id)}">View evidence</button>` : ""}</div>
      ${includeButton ? "" : `<small>First seen ${escape(date(issue.first_seen))} · Notification ${escape(issue.notification_status)}</small>`}
    </article>`;
  }
  function healthView(health) {
    if (!health || health.error)
      return '<p role="status">Monitoring health is unavailable.</p>';
    const today = health.budgets?.[0] || {};
    const sweepLate =
      !today.sweep_at || Date.now() - Date.parse(today.sweep_at) > 15 * 60000;
    const cleanupLate =
      !today.cleanup_at ||
      Date.now() - Date.parse(today.cleanup_at) > 90 * 60000;
    return `<details><summary>Monitoring health${sweepLate || cleanupLate || today.cleanup_backlog || health.failedNotifications ? ": attention needed" : ""}</summary>
      <p>${Number(health.groups)} groups · ${Number(health.flows)} flows · ${Number(health.receipts)} receipts<br>
      ${(Number(health.payloadBytes || 0) / 1048576).toFixed(2)} MiB evidence · ${(Number(health.physicalBytes || 0) / 1048576).toFixed(2)} MiB including indexes<br>
      ${Number(today.suppressed || 0)} suppressed · ${Number(today.client_dropped || 0)} dropped from local queues · ${Number(health.pending || 0)} pending notifications · ${Number(health.failedNotifications || 0)} failed deliveries<br>
      Emails reserved: ${Number(today.emails || 0)}/20 · Sentry attempts: ${Number(today.sentry || 0)}/100<br>
      Sweep: ${escape(date(today.sweep_at))}${sweepLate ? " (overdue)" : ""}<br>
      Cleanup: ${escape(date(today.cleanup_at))}${cleanupLate ? " (overdue)" : ""} · Backlog: ${Number(today.cleanup_backlog || 0)}</p></details>`;
  }
  async function render(container, filter = {}) {
    const scoped = filter.userId || filter.clientId;
    if (!scoped) {
      const query = new URL(root.location.href).searchParams;
      if (query.get("source") === "customers")
        return renderCustomerReports(container, filter.cursor);
      if (query.get("source") === "mobile")
        return renderMobileReports(container, query.get("offset"));
    }
    const params = new URLSearchParams({
      action: "issues",
      status: filter.status || "open",
    });
    if (filter.userId) params.set("user_id", filter.userId);
    if (filter.clientId) params.set("client_id", filter.clientId);
    if (filter.cursor) params.set("cursor", filter.cursor);
    const data = await root.fetchAPI(`/api/admin?${params}`);
    if (container.dataset?.view && container.dataset.view !== "reports") return;
    container.innerHTML = `<div class="report">
      ${data.processingPaused ? '<p role="alert">Incident collection and alerts are paused.</p>' : ""}
      ${filter.clientId ? "<p>Browser correlation is unverified.</p>" : ""}
      <div class="report-head">
      <select aria-label="Issue status" class="filter-input" data-issue-status><option value="open">Open and acknowledged</option><option value="resolved">Resolved</option><option value="all">All statuses</option></select>
      <small>Last 24 hours</small>
      ${scoped ? '<button class="btn-secondary" data-issue-refresh>Refresh</button>' : '<div class="account-actions"><a class="btn-secondary" href="/admin/reports?source=customers">Customer reports</a><a class="btn-secondary" href="/admin/reports?source=mobile">Mobile reports</a></div>'}
      </div>${scoped ? "" : healthView(data.health)}</div>
      <div data-issue-list>${(data.issues || []).map((issue) => summary(issue)).join("") || '<p class="empty-state">No issues match this view.</p>'}</div>
      ${data.nextCursor ? '<button class="btn-secondary" data-issue-next>Next 50</button>' : ""}`;
    const select = container.querySelector("[data-issue-status]");
    select.value = filter.status || "open";
    const reload = (next) =>
      render(container, next).catch((error) =>
        root.openModal("Issues unavailable", `<p>${escape(error.message)}</p>`),
      );
    select.addEventListener("change", () =>
      reload({ ...filter, status: select.value, cursor: null }),
    );
    container
      .querySelector("[data-issue-refresh]")
      ?.addEventListener("click", () => reload({ ...filter, cursor: null }));
    container
      .querySelector("[data-issue-next]")
      ?.addEventListener("click", () =>
        reload({ ...filter, cursor: data.nextCursor }),
      );
    for (const button of container.querySelectorAll("[data-issue-id]"))
      button.addEventListener("click", () => detail(button.dataset.issueId));
    if (!filter.userId && !filter.clientId && !filter.cursor) {
      const incident = new URL(root.location.href).searchParams.get("incident");
      if (incident && uuid.test(incident)) await detail(incident);
    }
  }
  async function renderMobileReports(container, rawOffset) {
    const offset =
      /^\d{1,6}$/.test(rawOffset) && rawOffset % 50 === 0
        ? Number(rawOffset)
        : 0;
    const { requests } = await root.fetchAPI(
      `/api/mobile/report?offset=${offset}`,
    );
    if (container.dataset?.view && container.dataset.view !== "reports") return;
    const reasons = {
      offensive: "Offensive content",
      incorrect: "Incorrect details",
      other: "Other",
    };
    const reference = (id) => (uuid.test(id) ? id : "Not provided");
    const page = (start, label) =>
      `<a class="btn-secondary" href="/admin/reports?source=mobile&amp;offset=${start}">${label}</a>`;
    container.innerHTML = `<div class="report">
      <div class="report-head"><h3>Mobile reports</h3>
        <a class="btn-secondary" href="/admin/reports">Back to issues</a></div>
      ${requests.length ? `<small>Pending · Oldest first · ${offset + 1} to ${offset + requests.length}</small>` : ""}
      ${
        requests
          .map(
            (report) => `<article class="issue-line">
        <div><strong>${escape(reasons[report.reason] || "Unknown reason")}</strong>
          <small>${escape(date(report.created_at))} · ${report.platform === "ios" ? "iOS" : "Android"} · ${report.identity_kind === "guest" ? "Guest" : "Member"}</small></div>
        <div>Ticket <code>${reference(report.id)}</code><br>
          Account <code>${reference(report.owner_id)}</code><br>
          Generation or model <code>${reference(report.generation_id)}</code></div>
      </article>`,
          )
          .join("") ||
        `<p class="empty-state">${offset ? "No more mobile reports." : "No pending mobile reports."}</p>`
      }
      <nav class="account-actions" aria-label="Mobile report pages">
        ${offset ? page(offset - 50, "Previous 50") : ""}
        ${requests.length === 50 && offset < 999950 ? page(offset + 50, "Next 50") : ""}
      </nav></div>`;
  }
  async function renderCustomerReports(container, cursor) {
    const params = new URLSearchParams({ action: "customer-reports" });
    if (cursor) params.set("cursor", cursor);
    const data = await root.fetchAPI(`/api/admin?${params}`);
    if (container.dataset?.view && container.dataset.view !== "reports") return;
    container.innerHTML = `<div class="report-head"><h3>Customer reports</h3>
      <a class="btn-secondary" href="/admin/reports">Back to issues</a></div>
      ${
        (data.reports || [])
          .map(
            (
              report,
            ) => `<article class="card" style="margin-bottom:12px;padding:16px;overflow-wrap:anywhere">
        <strong>${escape(String(report.category).replace(/_/g, " "))}</strong>
        <p>${escape(date(report.createdAt))}<br>${escape(report.userEmail || (report.userId ? "Account linked" : "No verified account"))}<br>Version ${escape(report.extensionVersion)}${report.photoCount == null ? "" : ` · ${Number(report.photoCount)} photos`}</p>
        <p style="white-space:pre-wrap">${escape(report.message)}</p>
        <div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn-secondary" data-report-id="${escape(report.id)}">View report</button>
        ${report.userId && uuid.test(report.userId) ? `<button class="btn-secondary" data-report-account="${escape(report.userId)}">Account</button> <button class="btn-secondary" data-report-logs="${escape(report.userId)}">Account logs</button>` : ""}</div>
      </article>`,
          )
          .join("") || '<p class="empty-state">No saved customer reports.</p>'
      }
      ${data.nextCursor ? '<button class="btn-secondary" data-report-next>Next 50</button>' : ""}`;
    const reload = (next) =>
      renderCustomerReports(container, next).catch((error) =>
        root.openModal(
          "Customer reports unavailable",
          `<p>${escape(error.message)}</p>`,
        ),
      );
    container
      .querySelector("[data-report-next]")
      ?.addEventListener("click", () => reload(data.nextCursor));
    for (const button of container.querySelectorAll("[data-report-id]"))
      button.addEventListener("click", () => {
        if (uuid.test(button.dataset.reportId))
          root.showLogDetails(button.dataset.reportId);
      });
    for (const button of container.querySelectorAll("[data-report-account]"))
      button.addEventListener("click", () =>
        root.openAccountForIssue(button.dataset.reportAccount),
      );
    for (const button of container.querySelectorAll("[data-report-logs]"))
      button.addEventListener("click", () =>
        root.openLogsForUser(button.dataset.reportLogs, "", "all"),
      );
  }
  async function detail(id) {
    try {
      if (!uuid.test(id)) return;
      const data = await root.fetchAPI(
        `/api/admin?action=issue-detail&id=${encodeURIComponent(id)}`,
        { force: true },
      );
      if (data.customerReportId && uuid.test(data.customerReportId))
        return root.showLogDetails(data.customerReportId);
      const issue = data.issue;
      root.openModal(
        "Issue details",
        `<div id="issue-detail-content">${summary(issue, false)}
        ${(data.batches || []).map(batchView).join("")}${data.batchEvidenceError ? '<p role="status">Batch history is temporarily unavailable.</p>' : ""}
        <div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn-secondary" data-state="acknowledged">Acknowledge</button><button class="btn-secondary" data-state="resolved">Resolve</button><button class="btn-secondary" data-state="open">Reopen</button></div>
        <p>${escape(issue.notification_error || "")}</p><h3>Evidence</h3>
        ${(issue.examples || []).map((example) => `<section class="card" style="padding:12px;margin:12px 0"><p>${escape(date(example.occurredAt))} · ${example.identityVerified ? "Verified identity" : example.trustedSource ? "Server context" : "Unverified correlation"} · ${escape(example.source)}</p><pre style="white-space:pre-wrap;overflow-wrap:anywhere">${escape(JSON.stringify(example.context, null, 2))}</pre></section>`).join("") || "<p>Diagnostic evidence has expired.</p>"}
        <h3>Related operations</h3>${data.moreOperations ? "<p>Showing the 50 most recent operations. Use account logs for older activity.</p>" : ""}${(data.operations || []).map((operation) => `<section class="card" style="padding:12px;margin:12px 0"><p>${escape(operation.operation_id)}<br>${escape(operation.stage)} · ${escape(date(operation.updated_at))}</p><pre style="white-space:pre-wrap">${escape(JSON.stringify(operation.progress, null, 2))}</pre>${operation.user_id ? `<button class="btn-secondary" data-user-logs="${escape(operation.user_id)}">Account logs</button> <button class="btn-secondary" data-user-account="${escape(operation.user_id)}">Account</button>` : ""}</section>`).join("") || "<p>No linked operation.</p>"}</div>`,
      );
      const container = document.getElementById("issue-detail-content");
      for (const button of container.querySelectorAll("[data-user-account]"))
        button.addEventListener("click", () =>
          root.openAccountForIssue(button.dataset.userAccount),
        );
      for (const button of container.querySelectorAll("[data-state]"))
        button.addEventListener("click", async () => {
          button.disabled = true;
          try {
            await root.fetchAPI("/api/admin?action=issue-state", {
              method: "POST",
              body: JSON.stringify({ id, status: button.dataset.state }),
            });
            await detail(id);
          } catch (error) {
            root.openModal("Update failed", `<p>${escape(error.message)}</p>`);
          }
        });
      for (const button of container.querySelectorAll("[data-user-logs]"))
        button.addEventListener("click", () =>
          root.openLogsForUser(button.dataset.userLogs, "", "all"),
        );
    } catch (error) {
      root.openModal("Issue unavailable", `<p>${escape(error.message)}</p>`);
    }
  }
  async function openUser(userId) {
    root.openModal(
      "Recent issues",
      '<div id="user-recent-issues">Loading recent issues...</div>',
    );
    await render(document.getElementById("user-recent-issues"), {
      userId,
      status: "all",
    });
  }
  async function openClient(clientId) {
    root.openModal(
      "Recent browser issues",
      '<div id="user-recent-issues">Loading recent issues...</div>',
    );
    await render(document.getElementById("user-recent-issues"), {
      clientId,
      status: "all",
    });
  }
  root.AutoListerIssues = { render, detail, openUser, openClient, summary };
})(globalThis);
