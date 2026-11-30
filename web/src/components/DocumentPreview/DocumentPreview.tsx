import { useQuery } from "@tanstack/react-query";
import { ExternalLink } from "lucide-react";
import { useId, useState } from "react";

import { ApiError } from "../../api/client";
import { useAuth } from "../../auth/AuthProvider";
import { documentContentUrl, getDocumentChunk } from "../../features/documents/api";
import {
  splitHighlightedContext,
  supportsOriginalContentPreview,
} from "../../features/documents/preview";
import { Button } from "../Button/Button";
import { OverlayDialog } from "../ui";
import "./DocumentPreview.css";

export type DocumentPreviewTarget = {
  documentId: string;
  documentName: string;
  fileSuffix?: string | null;
  chunkId?: string | null;
  pageNumber?: number | null;
};

export function DocumentPreviewContent({ target }: { target: DocumentPreviewTarget }) {
  const auth = useAuth();
  const previewId = useId();
  const [view, setView] = useState(target.chunkId ? "context" : "original");
  const canOpenOriginal = supportsOriginalContentPreview(target.fileSuffix);
  const contentUrl = documentContentUrl(target.documentId);
  const chunkId = target.chunkId;
  const identity = auth.status === "authenticated" ? auth.username : "";
  const chunk = useQuery({
    queryKey: ["document-preview", identity, previewId, target.documentId, chunkId],
    queryFn: ({ signal }) => getDocumentChunk(auth.request, target.documentId, chunkId!, signal),
    enabled: auth.status === "authenticated" && Boolean(chunkId),
    gcTime: 0,
    retry: false,
  });
  const original = useQuery({
    queryKey: ["document-preview-original", identity, previewId, target.documentId],
    queryFn: async ({ signal }) => {
      await auth.request<void>(contentUrl, { method: "HEAD", signal });
      return true;
    },
    enabled: auth.status === "authenticated" && canOpenOriginal && view === "original",
    gcTime: 0,
    retry: false,
  });

  const context = chunk.data;
  const segments = context && splitHighlightedContext(
    context.context_text,
    context.highlight_start,
    context.highlight_end,
  );
  const pageNumber = context?.page_number ?? target.pageNumber;
  const section = context?.section;
  const isPdf = target.fileSuffix?.trim().toLowerCase() === ".pdf";
  const canEmbedOriginal = !isPdf || navigator.pdfViewerEnabled !== false;
  const originalUrl = isPdf && pageNumber && Number.isSafeInteger(pageNumber) && pageNumber > 0
    ? `${contentUrl}#page=${pageNumber}`
    : contentUrl;

  return (
    <div className="document-preview">
      {chunkId && canOpenOriginal ? (
        <div className="document-preview__switch" role="group" aria-label="预览内容">
          <Button size="sm" hierarchy="secondary" aria-pressed={view === "context"} onClick={() => setView("context")}>
            片段上下文
          </Button>
          <Button size="sm" hierarchy="secondary" aria-pressed={view === "original"} onClick={() => setView("original")}>
            原文
          </Button>
        </div>
      ) : null}
      {view === "context" ? (
        <div className="document-preview__context">
          {chunk.isPending ? <p role="status">正在加载片段上下文…</p> : null}
          {chunk.error ? (
            <p role="alert">
              {chunk.error instanceof ApiError ? chunk.error.message : "片段上下文加载失败，请稍后重试。"}
            </p>
          ) : null}
          {segments ? (
            <>
              {pageNumber || section ? (
                <p className="document-preview__location">
                  {[pageNumber ? `第 ${pageNumber} 页` : null, section].filter(Boolean).join(" · ")}
                </p>
              ) : null}
              <p className="document-preview__excerpt">
                {segments.before}
                {segments.hasHighlight ? <mark>{segments.highlight}</mark> : null}
                {segments.after}
              </p>
            </>
          ) : null}
        </div>
      ) : canOpenOriginal ? (
        <div className="document-preview__original">
          {original.isPending ? <p role="status">正在加载原文…</p> : null}
          {original.error ? (
            <p role="alert">
              {original.error instanceof ApiError && original.error.status === 404
                ? "原文已删除或不可访问。"
                : "原文加载失败，请稍后重试。"}
            </p>
          ) : null}
          {original.isSuccess ? (
            <>
              {canEmbedOriginal ? (
                <iframe className="document-preview__frame" title="文档原文" src={originalUrl} tabIndex={0} />
              ) : null}
              <a className="document-preview__external" href={originalUrl} target="_blank" rel="noopener noreferrer">
                在新标签页打开原文
                <ExternalLink size={14} aria-hidden="true" />
              </a>
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function DocumentPreviewDrawer({
  target,
  onClose,
  returnFocusTo,
}: {
  target: DocumentPreviewTarget;
  onClose: () => void;
  returnFocusTo?: HTMLElement | null;
}) {
  return (
    <OverlayDialog
      open
      variant="drawer"
      title="文档预览"
      closeLabel="关闭文档预览"
      panelClassName="document-preview-drawer"
      onClose={onClose}
      returnFocusTo={returnFocusTo}
    >
      <h3 className="document-preview-drawer__name">{target.documentName}</h3>
      <DocumentPreviewContent target={target} />
    </OverlayDialog>
  );
}
