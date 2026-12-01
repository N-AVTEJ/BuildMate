"use client";

import { useEffect, useState } from "react";
import { validateBuilderGitHubProfile } from "@/lib/builder-application-validation";

export interface BuilderApplicationItem {
  id: string;
  name: string;
  email: string;
  hasResume?: boolean;
  resumeFormat?: "pdf" | "docx" | "unknown" | null;
  resumeUrl?: string;
  githubUrl: string | null;
  message: string | null;
  status: "PENDING" | "APPROVED" | "REJECTED";
  createdAt: string;
}

interface ResumeMetadata {
  available: boolean;
  viewUrl: string;
  downloadUrl: string;
  filename: string;
  contentType: string;
}

interface PreviewModalState {
  appId: string;
  applicantName: string;
  filename: string;
  kind: "pdf" | "docx" | "external";
  previewUrl: string;
  openTabUrl: string;
  downloadUrl: string;
  isObjectUrl: boolean;
}

export function BuilderApplicationsTable({
  initialApplications,
}: {
  initialApplications: BuilderApplicationItem[];
}) {
  const [applications, setApplications] = useState<BuilderApplicationItem[]>(initialApplications);
  const [filter, setFilter] = useState<"ALL" | "PENDING" | "APPROVED" | "REJECTED">("PENDING");
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const [resumeLoading, setResumeLoading] = useState<{ id: string; action: "view" | "download" } | null>(null);
  const [resumeUnavailable, setResumeUnavailable] = useState<Record<string, string>>({});
  const [previewModal, setPreviewModal] = useState<PreviewModalState | null>(null);
  const [statusMessage, setStatusMessage] = useState<{ id: string; text: string; type: "success" | "error" } | null>(null);

  const previewObjectUrl = previewModal?.isObjectUrl ? previewModal.previewUrl : null;

  useEffect(() => {
    return () => {
      if (previewObjectUrl) {
        URL.revokeObjectURL(previewObjectUrl);
      }
    };
  }, [previewObjectUrl]);

  useEffect(() => {
    if (!previewModal) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setPreviewModal(null);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [previewModal]);

  const filteredApps = applications.filter((app) => {
    if (filter === "ALL") return true;
    return app.status === filter;
  });

  const triggerBrowserDownload = (href: string, filename: string, external = false) => {
    const link = document.createElement("a");
    link.href = href;
    if (external) {
      link.target = "_blank";
      link.rel = "noopener noreferrer";
    }
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
  };

  const fetchResumeMetadata = async (appId: string): Promise<ResumeMetadata | null> => {
    const res = await fetch(`/api/admin/builder-applications/${appId}/resume`, {
      credentials: "same-origin",
    });
    const data = await res.json().catch(() => ({}));

    if (!res.ok || !data?.available || !data?.viewUrl || !data?.downloadUrl) {
      const msg =
        typeof data?.error === "string" && data.error
          ? data.error
          : `Resume unavailable (HTTP ${res.status}).`;
      setResumeUnavailable((prev) => ({ ...prev, [appId]: msg }));
      setStatusMessage({ id: appId, text: msg, type: "error" });
      return null;
    }

    return data as ResumeMetadata;
  };

  const handleDownloadResume = async (app: BuilderApplicationItem) => {
    if (resumeLoading !== null) return;
    setResumeLoading({ id: app.id, action: "download" });
    setStatusMessage(null);

    try {
      const meta = await fetchResumeMetadata(app.id);
      if (!meta) return;

      if (meta.downloadUrl.startsWith("/")) {
        const fileRes = await fetch(meta.downloadUrl, { credentials: "same-origin" });
        if (!fileRes.ok) {
          const errData = await fileRes.json().catch(() => ({}));
          const msg =
            typeof errData?.error === "string" && errData.error
              ? errData.error
              : `Resume download failed (HTTP ${fileRes.status}).`;
          setResumeUnavailable((prev) => ({ ...prev, [app.id]: msg }));
          setStatusMessage({ id: app.id, text: msg, type: "error" });
          return;
        }

        const blob = await fileRes.blob();
        const objectUrl = URL.createObjectURL(blob);
        triggerBrowserDownload(objectUrl, meta.filename || "resume");
        setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
      } else {
        triggerBrowserDownload(meta.downloadUrl, meta.filename || "resume", true);
      }
    } catch (err: unknown) {
      setStatusMessage({
        id: app.id,
        text: err instanceof Error ? err.message : "Failed to download resume.",
        type: "error",
      });
    } finally {
      setResumeLoading(null);
    }
  };

  const handleViewResume = async (app: BuilderApplicationItem) => {
    if (resumeLoading !== null) return;
    setResumeLoading({ id: app.id, action: "view" });
    setStatusMessage(null);

    try {
      const meta = await fetchResumeMetadata(app.id);
      if (!meta) return;

      const lowerContentType = meta.contentType?.toLowerCase() || "";
      const lowerFilename = meta.filename?.toLowerCase() || "";
      const isDocx =
        lowerContentType.includes("wordprocessingml") ||
        lowerContentType.includes("msword") ||
        lowerFilename.endsWith(".docx");

      if (isDocx) {
        setPreviewModal({
          appId: app.id,
          applicantName: app.name,
          filename: meta.filename || "resume.docx",
          kind: "docx",
          previewUrl: "",
          openTabUrl: meta.viewUrl,
          downloadUrl: meta.downloadUrl,
          isObjectUrl: false,
        });
        return;
      }

      if (meta.viewUrl.startsWith("/")) {
        const fileRes = await fetch(meta.viewUrl, { credentials: "same-origin" });
        if (!fileRes.ok) {
          const errData = await fileRes.json().catch(() => ({}));
          const msg =
            typeof errData?.error === "string" && errData.error
              ? errData.error
              : `Resume preview failed (HTTP ${fileRes.status}).`;
          setResumeUnavailable((prev) => ({ ...prev, [app.id]: msg }));
          setStatusMessage({ id: app.id, text: msg, type: "error" });
          return;
        }

        const respType = fileRes.headers.get("content-type")?.toLowerCase() || "";
        if (!respType.includes("application/pdf")) {
          setStatusMessage({
            id: app.id,
            text: "Inline preview is only supported for PDF files. Please use Download.",
            type: "error",
          });
          return;
        }

        const blob = await fileRes.blob();
        const objectUrl = URL.createObjectURL(blob);
        setPreviewModal({
          appId: app.id,
          applicantName: app.name,
          filename: meta.filename || "resume.pdf",
          kind: "pdf",
          previewUrl: objectUrl,
          openTabUrl: meta.viewUrl,
          downloadUrl: meta.downloadUrl,
          isObjectUrl: true,
        });
      } else {
        setPreviewModal({
          appId: app.id,
          applicantName: app.name,
          filename: meta.filename || "resume",
          kind: "external",
          previewUrl: meta.viewUrl,
          openTabUrl: meta.viewUrl,
          downloadUrl: meta.downloadUrl,
          isObjectUrl: false,
        });
      }
    } catch (err: unknown) {
      setStatusMessage({
        id: app.id,
        text: err instanceof Error ? err.message : "Failed to open resume preview.",
        type: "error",
      });
    } finally {
      setResumeLoading(null);
    }
  };

  const handleAction = async (id: string, action: "APPROVE" | "REJECT" | "RESEND_SETUP") => {
    if (loadingId !== null) return;
    setLoadingId(id);
    setStatusMessage(null);

    try {
      const res = await fetch(`/api/admin/builder-applications/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || `Failed to ${action.toLowerCase()} application.`);
      }

      if (action !== "RESEND_SETUP") {
        setApplications((prev) =>
          prev.map((app) =>
            app.id === id ? { ...app, status: action === "APPROVE" ? "APPROVED" : "REJECTED" } : app
          )
        );
      }

      const targetApp = applications.find((a) => a.id === id);
      if (action === "APPROVE") {
        setStatusMessage({
          id,
          text: `Application for ${targetApp?.email} APPROVED! Account provisioned and setup invitation link dispatched.`,
          type: "success",
        });
      } else if (action === "RESEND_SETUP") {
        setStatusMessage({
          id,
          text: `Setup invitation link re-sent to ${targetApp?.email}!`,
          type: "success",
        });
      } else {
        setStatusMessage({
          id,
          text: `Application for ${targetApp?.email} REJECTED. No account or role created.`,
          type: "success",
        });
      }
    } catch (err: any) {
      setStatusMessage({
        id,
        text: err.message || "Action failed.",
        type: "error",
      });
    } finally {
      setLoadingId(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Filter Tabs & Manual Provisioning Notice */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="flex items-center gap-2">
          {(["PENDING", "APPROVED", "REJECTED", "ALL"] as const).map((tab) => {
            const count =
              tab === "ALL"
                ? applications.length
                : applications.filter((a) => a.status === tab).length;

            return (
              <button
                key={tab}
                onClick={() => setFilter(tab)}
                className={`neo-btn px-3.5 py-1.5 text-xs font-heading font-black uppercase tracking-wider rounded-xl transition ${
                  filter === tab
                    ? "bg-black text-[#ffe17c] border-2 border-black"
                    : "bg-white text-black hover:bg-black/5 border-2 border-black"
                }`}
              >
                {tab.toLowerCase()} ({count})
              </button>
            );
          })}
        </div>

        <div className="text-xs font-mono font-bold bg-[#ffe17c] border-2 border-black px-3 py-1.5 rounded-xl neo-shadow-sm flex items-center gap-2">
          <span>🔒 Vetting Policy:</span>
          <span>Admin Review &amp; Automated Setup Link Dispatch</span>
        </div>
      </div>

      {/* Global Status Message / Toast */}
      {statusMessage && (
        <div
          className={`p-4 rounded-xl border-2 border-black neo-shadow-sm text-xs font-bold ${
            statusMessage.type === "success"
              ? "bg-emerald-100 text-emerald-950 border-emerald-900"
              : "bg-rose-100 text-rose-950 border-rose-900"
          }`}
        >
          {statusMessage.text}
        </div>
      )}

      {/* Applications Table */}
      {filteredApps.length === 0 ? (
        <div className="bg-white rounded-2xl border-2 border-black p-12 text-center neo-shadow-lg">
          <div className="w-16 h-16 rounded-2xl bg-[#ffe17c] border-2 border-black text-black flex items-center justify-center text-3xl mx-auto mb-4 neo-shadow-sm">
            📭
          </div>
          <h3 className="text-xl font-heading font-black text-black">
            No {filter !== "ALL" ? filter.toLowerCase() : ""} applications found
          </h3>
          <p className="mt-2 text-sm text-black/70 font-medium max-w-sm mx-auto leading-relaxed">
            New builder applications submitted via <span className="font-mono text-xs font-bold text-black bg-[#ffe17c] px-1 py-0.5 border border-black rounded">/builder/apply</span> will appear here.
          </p>
        </div>
      ) : (
        <div className="bg-white rounded-2xl border-2 border-black neo-shadow-lg overflow-hidden">
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y-2 divide-black text-left text-sm">
              <thead className="bg-black text-[#ffe17c] text-xs font-heading font-black uppercase tracking-wider">
                <tr>
                  <th scope="col" className="px-6 py-4 border-r-2 border-black/20">Applicant</th>
                  <th scope="col" className="px-6 py-4 border-r-2 border-black/20">Email</th>
                  <th scope="col" className="px-6 py-4 border-r-2 border-black/20">GitHub Profile / Resume</th>
                  <th scope="col" className="px-6 py-4 border-r-2 border-black/20">Status</th>
                  <th scope="col" className="px-6 py-4 border-r-2 border-black/20">Background Note</th>
                  <th scope="col" className="px-6 py-4 border-r-2 border-black/20">Submitted</th>
                  <th scope="col" className="px-6 py-4 text-center">Review Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y-2 divide-black/10 bg-white">
                {filteredApps.map((app) => (
                  <tr key={app.id} className="hover:bg-[#ffe17c]/10 transition-colors">
                    {/* Applicant Name */}
                    <td className="px-6 py-4 whitespace-nowrap font-heading font-black text-black border-r-2 border-black/10">
                      {app.name}
                    </td>

                    {/* Email */}
                    <td className="px-6 py-4 whitespace-nowrap border-r-2 border-black/10">
                      <a
                        href={`mailto:${app.email}`}
                        className="text-black font-mono font-bold text-xs underline decoration-2 hover:bg-[#ffe17c] px-1 py-0.5 rounded"
                      >
                        {app.email}
                      </a>
                    </td>

                    {/* GitHub profile first, with resume as supporting material */}
                    <td className="px-6 py-4 border-r-2 border-black/10 space-y-1.5">
                      {(() => {
                        if (!app.githubUrl) {
                          return (
                            <span className="inline-flex rounded-lg border border-black/30 bg-black/5 px-2 py-1 text-[10px] font-heading font-black uppercase tracking-wider text-black/60">
                              GitHub not provided
                            </span>
                          );
                        }

                        const profile = validateBuilderGitHubProfile(app.githubUrl);
                        if (!profile.valid || !profile.normalizedUrl) {
                          return (
                            <span className="inline-flex rounded-lg border border-black/30 bg-black/5 px-2 py-1 text-[10px] font-heading font-black uppercase tracking-wider text-black/60">
                              Invalid GitHub profile
                            </span>
                          );
                        }

                        return (
                          <a
                            href={profile.normalizedUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex max-w-[240px] flex-col items-start gap-1 rounded-lg border-2 border-black bg-[#ffe17c] px-3 py-2 text-black hover:bg-black hover:text-[#ffe17c]"
                          >
                            <span className="text-[10px] font-heading font-black uppercase tracking-wider">
                              ★ GitHub Profile
                            </span>
                            <span className="max-w-full truncate text-xs font-mono font-bold underline">
                              {profile.normalizedUrl.replace(/^https?:\/\//, "")}
                            </span>
                          </a>
                        );
                      })()}
                      {(() => {
                        const hasResume = app.hasResume ?? Boolean(app.resumeUrl?.trim());
                        const unavailableReason = resumeUnavailable[app.id];
                        const isRowBusy = resumeLoading?.id === app.id;
                        const isAnyBusy = resumeLoading !== null;

                        if (!hasResume || unavailableReason) {
                          return (
                            <div className="space-y-1 max-w-[220px]">
                              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-heading font-black uppercase tracking-wider bg-rose-100 text-rose-950 border-2 border-black rounded-lg">
                                <span>⚠</span>
                                <span>Resume Unavailable</span>
                              </span>
                              <p className="text-[11px] font-semibold text-rose-900 leading-snug whitespace-normal">
                                {unavailableReason || "No resume file attached to this application."}
                              </p>
                            </div>
                          );
                        }

                        return (
                          <div className="flex flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              disabled={isAnyBusy}
                              onClick={() => handleViewResume(app)}
                              className="neo-btn inline-flex items-center gap-1 px-2.5 py-1 text-xs font-heading font-black uppercase tracking-wider bg-[#ffe17c] hover:bg-black hover:text-[#ffe17c] text-black border border-black rounded-lg transition disabled:opacity-50"
                            >
                              <span>{app.resumeFormat === "docx" ? "📄" : "👁"}</span>
                              <span>
                                {isRowBusy && resumeLoading?.action === "view"
                                  ? "Opening..."
                                  : app.resumeFormat === "docx"
                                  ? "Info"
                                  : "View"}
                              </span>
                            </button>
                            <button
                              type="button"
                              disabled={isAnyBusy}
                              onClick={() => handleDownloadResume(app)}
                              className="neo-btn inline-flex items-center gap-1 px-2.5 py-1 text-xs font-heading font-black uppercase tracking-wider bg-white hover:bg-[#b7c6c2] text-black border border-black rounded-lg transition disabled:opacity-50"
                            >
                              <span>⬇</span>
                              <span>
                                {isRowBusy && resumeLoading?.action === "download"
                                  ? "Downloading..."
                                  : "Download"}
                              </span>
                            </button>
                          </div>
                        );
                      })()}
                    </td>

                    {/* Status Badge */}
                    <td className="px-6 py-4 whitespace-nowrap border-r-2 border-black/10">
                      <span
                        className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-heading font-black uppercase tracking-wider border-2 border-black ${
                          app.status === "APPROVED"
                            ? "bg-emerald-200 text-emerald-950"
                            : app.status === "REJECTED"
                            ? "bg-rose-200 text-rose-950"
                            : "bg-[#ffe17c] text-black"
                        }`}
                      >
                        {app.status}
                      </span>
                    </td>

                    {/* Message / Background */}
                    <td className="px-6 py-4 text-black font-medium max-w-xs break-words border-r-2 border-black/10">
                      {app.message ? (
                        <span className="text-xs whitespace-pre-wrap leading-relaxed line-clamp-3">
                          {app.message}
                        </span>
                      ) : (
                        <span className="text-xs text-black/40 italic">None provided</span>
                      )}
                    </td>

                    {/* Submitted Timestamp */}
                    <td className="px-6 py-4 whitespace-nowrap text-xs text-black/70 font-mono font-bold border-r-2 border-black/10">
                      {new Date(app.createdAt).toLocaleString(undefined, {
                        year: "numeric",
                        month: "short",
                        day: "numeric",
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </td>

                    {/* Actions */}
                    <td className="px-6 py-4 whitespace-nowrap text-center">
                      {app.status === "PENDING" ? (
                        <div className="flex items-center justify-center gap-2">
                          <button
                            type="button"
                            disabled={loadingId !== null}
                            onClick={() => handleAction(app.id, "APPROVE")}
                            className="neo-btn px-3 py-1.5 bg-emerald-300 hover:bg-emerald-400 text-emerald-950 text-xs font-heading font-black uppercase tracking-wider rounded-lg border-2 border-black disabled:opacity-50 inline-flex items-center gap-1.5"
                          >
                            {loadingId === app.id && <span className="inline-block animate-spin text-xs">⏳</span>}
                            {loadingId === app.id ? "Approving..." : "Approve"}
                          </button>
                          <button
                            type="button"
                            disabled={loadingId !== null}
                            onClick={() => handleAction(app.id, "REJECT")}
                            className="neo-btn px-3 py-1.5 bg-rose-200 hover:bg-rose-300 text-rose-950 text-xs font-heading font-black uppercase tracking-wider rounded-lg border-2 border-black disabled:opacity-50 inline-flex items-center gap-1.5"
                          >
                            {loadingId === app.id && <span className="inline-block animate-spin text-xs">⏳</span>}
                            {loadingId === app.id ? "Rejecting..." : "Reject"}
                          </button>
                        </div>
                      ) : app.status === "APPROVED" ? (
                        <div className="flex items-center justify-center gap-2">
                          <button
                            type="button"
                            disabled={loadingId !== null}
                            onClick={() => handleAction(app.id, "RESEND_SETUP")}
                            className="neo-btn px-3 py-1.5 bg-[#ffe17c] hover:bg-[#ffd644] text-[#171e19] text-xs font-heading font-black uppercase tracking-wider rounded-lg border-2 border-black disabled:opacity-50 inline-flex items-center gap-1.5"
                          >
                            {loadingId === app.id && <span className="inline-block animate-spin text-xs">⏳</span>}
                            {loadingId === app.id ? "Sending..." : "Re-send Setup Link"}
                          </button>
                        </div>
                      ) : (
                        <span className="text-xs font-mono font-bold text-black/40">
                          Resolved ({app.status})
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Neo-Brutalist Resume Preview Modal */}
      {previewModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="resume-preview-title"
          onClick={() => setPreviewModal(null)}
          className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4"
        >
          <div
            onClick={(event) => event.stopPropagation()}
            className="bg-[#fffdf0] border-2 border-black rounded-2xl neo-shadow-lg w-full max-w-4xl overflow-hidden"
          >
            <div className="bg-black text-[#ffe17c] px-5 py-3.5 flex flex-wrap items-center justify-between gap-3">
              <h2
                id="resume-preview-title"
                className="font-heading font-black text-sm sm:text-base tracking-tight truncate"
              >
                {previewModal.applicantName} — {previewModal.filename}
              </h2>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={resumeLoading !== null}
                  onClick={() => {
                    const targetApp = applications.find((a) => a.id === previewModal.appId);
                    if (targetApp) {
                      void handleDownloadResume(targetApp);
                    }
                  }}
                  className="neo-btn px-3 py-1 bg-[#ffe17c] hover:bg-white text-black text-xs font-heading font-black uppercase tracking-wider rounded-lg border-2 border-black disabled:opacity-50"
                >
                  ⬇ Download
                </button>
                {previewModal.kind !== "docx" && (
                  <a
                    href={previewModal.openTabUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="neo-btn px-3 py-1 bg-white hover:bg-[#b7c6c2] text-black text-xs font-heading font-black uppercase tracking-wider rounded-lg border-2 border-black"
                  >
                    Open in New Tab
                  </a>
                )}
                <button
                  type="button"
                  onClick={() => setPreviewModal(null)}
                  aria-label="Close resume preview"
                  className="neo-btn px-3 py-1 bg-rose-200 hover:bg-rose-300 text-rose-950 text-xs font-heading font-black uppercase tracking-wider rounded-lg border-2 border-black"
                >
                  ✕
                </button>
              </div>
            </div>

            <div className="p-4 sm:p-6 bg-white">
              {previewModal.kind === "docx" ? (
                <div className="bg-[#ffe17c]/30 border-2 border-black rounded-xl p-8 text-center space-y-4">
                  <div className="text-4xl">📝</div>
                  <h3 className="font-heading font-black text-lg text-black">
                    Word Document (.docx) Preview Unavailable
                  </h3>
                  <p className="text-sm font-medium text-black/80 max-w-md mx-auto leading-relaxed">
                    Browsers cannot render <span className="font-mono font-bold">.docx</span> files inline.
                    Download the file to inspect it in Microsoft Word, LibreOffice, or Google Docs.
                  </p>
                  <button
                    type="button"
                    disabled={resumeLoading !== null}
                    onClick={() => {
                      const targetApp = applications.find((a) => a.id === previewModal.appId);
                      if (targetApp) {
                        void handleDownloadResume(targetApp);
                      }
                    }}
                    className="neo-btn inline-flex items-center gap-2 px-5 py-2.5 bg-[#ffe17c] hover:bg-black hover:text-[#ffe17c] text-black text-xs font-heading font-black uppercase tracking-wider rounded-xl border-2 border-black disabled:opacity-50"
                  >
                    <span>⬇</span>
                    <span>Download {previewModal.filename}</span>
                  </button>
                </div>
              ) : (
                <iframe
                  src={previewModal.previewUrl}
                  title={`Resume preview for ${previewModal.applicantName}`}
                  className="w-full h-[75vh] border-2 border-black rounded-xl bg-white"
                />
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
