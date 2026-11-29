import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ConversationList, MessageList, QaComposer, QaOverlay, SourcePanel, SummaryStatus } from "./QaWorkspace";
import type { QaJob, QaMessage, QaSource } from "../../features/qa/types";

const source: QaSource = { citation_id: "citation-1", document_id: "doc-1", document_name: "研究.md", page_number: 3, section: "方法", excerpt: "证据片段", reference: "研究.md#方法", truncated: false, source_type: "document" };
const failed: QaMessage = { message_id: "message-1", conversation_id: "conversation-1", turn_id: "turn-1", role: "assistant", status: "failed", mode: "auto", content: "", source_state: "none", retry_of_message_id: null, safe_error_code: "QA_ENGINE_UNAVAILABLE", trace_id: null, created_at: "now", updated_at: "now", completed_at: null, sources: [] };

describe("QA workspace components", () => {
  it("exposes explicit disabled loading controls only when another page exists", async () => {
    const loadConversations = vi.fn();
    const loadMessages = vi.fn();
    const { rerender } = render(<>
      <ConversationList
        items={[]}
        onSelect={vi.fn()}
        onNew={vi.fn()}
        hasMore
        loadingMore={false}
        onLoadMore={loadConversations}
      />
      <MessageList
        messages={[failed]}
        onSources={vi.fn()}
        onRetry={vi.fn()}
        hasOlder
        loadingOlder
        onLoadOlder={loadMessages}
      />
    </>);

    await userEvent.click(screen.getByRole("button", { name: "加载更多对话" }));
    expect(loadConversations).toHaveBeenCalledOnce();
    expect(screen.getByRole("button", { name: "正在加载更早消息…" })).toBeDisabled();

    rerender(<MessageList messages={[failed]} onSources={vi.fn()} onRetry={vi.fn()} />);
    expect(screen.queryByRole("button", { name: /加载更早消息/ })).not.toBeInTheDocument();
  });

  it("requires two documents and submits only on a non-composing shortcut", async () => {
    const submit = vi.fn();
    render(<QaComposer busy={false} documentCount={1} onSubmit={submit} />);
    expect(screen.getByRole("option", { name: "对比（需至少两篇文档）" })).toBeDisabled();
    const input = screen.getByLabelText("向这些文档提问");
    await userEvent.type(input, "什么是结论{enter}");
    expect(submit).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Enter", ctrlKey: true, isComposing: true });
    expect(submit).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Enter", ctrlKey: true });
    expect(submit).toHaveBeenCalledWith("什么是结论", "auto");
  });

  it("renders safe failure/retry and complete citation evidence", async () => {
    const retry = vi.fn();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(window.navigator, "clipboard", { configurable: true, value: { writeText } });
    render(<><MessageList messages={[failed]} onSources={vi.fn()} onRetry={retry} /><SourcePanel sources={[source]} /></>);
    expect(screen.getByRole("alert")).toHaveTextContent("QA_ENGINE_UNAVAILABLE");
    await userEvent.click(screen.getByRole("button", { name: "重试回答" }));
    expect(retry).toHaveBeenCalledWith(failed);
    expect(screen.getByText("研究.md#方法")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "复制引用 1" }));
    expect(writeText).toHaveBeenCalledWith("研究.md#方法");
    expect(screen.getByText("引用 1 已复制")).toBeVisible();
    writeText.mockRejectedValueOnce(new Error("private browser failure"));
    await userEvent.click(screen.getByRole("button", { name: "复制引用 1" }));
    expect(screen.getByText("复制失败，请手动选择引用文本")).toBeVisible();
    expect(document.body).not.toHaveTextContent("private browser failure");
  });

  it("blocks retry while another QA action is busy", () => {
    render(<MessageList messages={[failed]} onSources={vi.fn()} onRetry={vi.fn()} busy />);
    expect(screen.getByRole("button", { name: "重试回答" })).toBeDisabled();
  });

  it("copies historical graph citations using only the current summary scope", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(window.navigator, "clipboard", { configurable: true, value: { writeText } });
    const historical: QaSource = {
      ...source, citation_id: "G-0123456789", source_type: "graph", document_name: "", excerpt: "", reference: " ",
    };
    const { rerender } = render(<SourcePanel sources={[historical]} summaryDocuments={[
      { document_id: "doc-1", document_name: "同一篇文档.md", position: 0 },
    ]} />);
    expect(screen.getByText("这条历史引用没有保存证据片段。")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "复制引用 1" }));
    expect(writeText).toHaveBeenLastCalledWith("[G-0123456789] 同一篇文档.md");

    rerender(<SourcePanel sources={[historical]} summaryDocuments={[
      { document_id: "another-doc", document_name: "另一篇文档.md", position: 0 },
    ]} />);
    await userEvent.click(screen.getByRole("button", { name: "复制引用 1" }));
    expect(writeText).toHaveBeenLastCalledWith("[G-0123456789]");
    expect(screen.queryByText("另一篇文档.md")).not.toBeInTheDocument();
    rerender(<SourcePanel sources={[{ ...historical, citation_id: "" }]} summaryDocuments={[]} />);
    expect(screen.getByRole("button", { name: "复制引用 1" })).toBeDisabled();
  });

  it("explains how to recover from a summary capacity failure", () => {
    const capacity: QaMessage = { ...failed, mode: "summary", safe_error_code: "QA_SUMMARY_CONTEXT_CAPACITY" };
    render(<MessageList messages={[capacity]} onSources={vi.fn()} onRetry={vi.fn()} />);
    expect(screen.getByRole("alert")).toHaveTextContent("请用更少或更短的文档新建对话，再生成摘要。");
    expect(screen.queryByRole("button", { name: "重试摘要" })).not.toBeInTheDocument();
    expect(screen.queryByText("QA_SUMMARY_CONTEXT_CAPACITY")).not.toBeInTheDocument();
  });

  it("explains that the selected documents did not provide usable summary content", () => {
    const noEvidence: QaMessage = { ...failed, mode: "summary", safe_error_code: "QA_SUMMARY_NO_EVIDENCE" };
    render(<MessageList messages={[noEvidence]} onSources={vi.fn()} onRetry={vi.fn()} />);
    expect(screen.getByRole("alert")).toHaveTextContent("选择有可读文本的文档新建对话。");
    expect(screen.queryByRole("button", { name: "重试摘要" })).not.toBeInTheDocument();
    expect(screen.queryByText("QA_SUMMARY_NO_EVIDENCE")).not.toBeInTheDocument();
  });

  it("offers identifier-only answer and citation note actions only for completed answers", () => {
    const completed: QaMessage = {
      ...failed,
      message_id: "answer & 1",
      status: "completed",
      content: "答案正文不应进入 URL",
      sources: [source],
    };
    const pending: QaMessage = { ...failed, message_id: "pending-1", status: "pending", sources: [source] };
    render(<MessageList messages={[completed, failed, pending]} onSources={vi.fn()} onRetry={vi.fn()} />);

    expect(screen.getByRole("link", { name: "记为笔记" })).toHaveAttribute(
      "href",
      "/notes?source_kind=qa_answer&qa_message_id=answer+%26+1",
    );
    expect(screen.getByRole("link", { name: "记录此引用" })).toHaveAttribute(
      "href",
      "/notes?source_kind=qa_citation&qa_message_id=answer+%26+1&citation_id=citation-1",
    );
    expect(screen.getByRole("link", { name: "记为笔记" })).not.toHaveAttribute("href", expect.stringContaining("答案正文"));
    expect(screen.queryAllByRole("link", { name: "记为笔记" })).toHaveLength(1);
  });

  it("hides note actions when the Notes route is disabled", () => {
    const completed: QaMessage = { ...failed, status: "completed", content: "答案", sources: [source] };
    render(<MessageList messages={[completed]} notesEnabled={false} onSources={vi.fn()} onRetry={vi.fn()} />);
    expect(screen.queryByRole("link", { name: "记为笔记" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "记录此引用" })).not.toBeInTheDocument();
  });

  it("renders a decorative cue only while summary work is active", () => {
    const job: QaJob = { job_id: "job-1", conversation_id: "conversation-1", input_message_id: "input-1", assistant_message_id: "assistant-1", status: "running", stage: "summarizing", progress: 40, cancel_requested_at: null, attempt_count: 1, max_attempts: 3, safe_error_code: null, trace_id: null, created_at: "now", started_at: "now", finished_at: null, updated_at: "now" };
    const { rerender } = render(<SummaryStatus job={job} onCancel={vi.fn()} />);
    expect(document.querySelector(".qa-summary-status__skeleton")).toBeInTheDocument();
    rerender(<SummaryStatus job={{ ...job, status: "completed", progress: 100 }} onCancel={vi.fn()} />);
    expect(document.querySelector(".qa-summary-status__skeleton")).not.toBeInTheDocument();
  });

  it("traps focus, closes on Escape and returns focus", async () => {
    const close = vi.fn();
    const trigger = document.createElement("button");
    document.body.append(trigger); trigger.focus();
    const { unmount } = render(<QaOverlay title="引用来源" returnFocusTo={trigger} onClose={close}><button>内部操作</button></QaOverlay>);
    expect(screen.getByRole("button", { name: "关闭引用来源" })).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    expect(close).toHaveBeenCalled();
    unmount();
    expect(trigger).toHaveFocus();
    trigger.remove();
  });
});
