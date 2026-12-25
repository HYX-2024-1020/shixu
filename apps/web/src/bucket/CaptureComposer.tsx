import {
  forwardRef,
  useState,
  useRef,
  useImperativeHandle,
  useEffect,
} from "react";
import { ArrowDown, LoaderCircle, Paperclip, X } from "lucide-react";
import { SAMPLE_TEXT, SAMPLE_FILE } from "./demo";
import { supportedFiles } from "./ingest";
import { writeDraft, readAttachmentBlob } from "./store";
import type { Attachment } from "./types";
import { errorMessage } from "./error-message";
import { useTransientUI } from "./useTransientUI";
// 单个附件不合规时跳过它；再加入会超出数量或容量上限时停止接收后续文件。
function collectAttachments(
  attachments: Attachment[],
  files: FileList | File[],
  cloudActive: boolean,
  notify: (message: string) => void,
): Attachment[] {
  const next = [...attachments];
  for (const file of Array.from(files)) {
    const cloud = !!window.desktop && cloudActive;
    const fileLimitMiB = cloud ? 10 : 32;
    const batchLimitMiB = cloud ? 20 : 96;
    if (file.size > fileLimitMiB * 1024 * 1024) {
      notify(`${file.name} 超过${fileLimitMiB} MiB，请选择较小的文件`);
      continue;
    }
    if (next.length >= 8) {
      notify("一次最多放入8个附件");
      break;
    }
    if (
      next.reduce((n, a) => n + a.size, 0) + file.size >
      batchLimitMiB * 1024 * 1024
    ) {
      notify(`这一组附件合计不能超过${batchLimitMiB} MiB`);
      break;
    }
    if (file.name.length > 200) {
      notify("文件名过长，请缩短后重试");
      continue;
    }
    next.push({
      id: crypto.randomUUID(),
      name: file.name,
      size: file.size,
      type: file.type,
      blob: file,
    });
    if (!supportedFiles.test(file.name))
      notify(`${file.name} 已保存为附件；此格式暂不能提取内容`);
  }
  return next;
}

type Draft = { text: string; attachments: Attachment[] };
export type ComposerHandle = {
  restore: (draft: Draft) => void;
  drop: (data: DataTransfer) => void;
  fillSample: () => void;
};
type Props = {
  loaded: boolean;
  loadError: string;
  onReload: () => void;
  submitting: boolean;
  drag: boolean;
  setDrag: (value: boolean) => void;
  cloudActive: boolean;
  notify: (message: string) => void;
  onSubmit: (
    text: string,
    attachments: Attachment[],
    clear: () => Promise<void>,
  ) => Promise<void>;
};
export default forwardRef<ComposerHandle, Props>(function CaptureComposer(
  {
    loaded,
    loadError,
    onReload,
    submitting,
    drag,
    setDrag,
    cloudActive,
    notify,
    onSubmit,
  },
  ref,
) {
  const [text, setText] = useState("");
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const input = useRef<HTMLInputElement>(null),
    textarea = useRef<HTMLTextAreaElement>(null);
  const [dropVisible, setDropVisible] = useState(false);
  useTransientUI(drag, () => setDrag(false));
  useEffect(() => {
    if (drag) {
      setDropVisible(true);
      return;
    }
    const timer = setTimeout(() => setDropVisible(false), 150);
    return () => clearTimeout(timer);
  }, [drag]);

  const draftTimer = useRef<number>(0);
  useEffect(() => {
    if (!loaded) return;
    const flush = () => {
      clearTimeout(draftTimer.current);
      return writeDraft({ text, attachments });
    };
    window.flushDesktopDraft = flush;
    draftTimer.current = window.setTimeout(
      () => void flush().catch((error) => notify(errorMessage(error))),
      400,
    );
    return () => {
      clearTimeout(draftTimer.current);
      delete window.flushDesktopDraft;
    };
  }, [text, attachments, loaded, notify]);
  function submit() {
    if (!loaded || submitting) return;
    return onSubmit(text, attachments, () => {
      clearTimeout(draftTimer.current);
      setText("");
      setAttachments([]);
      return writeDraft({ text: "", attachments: [] });
    });
  }
  function addFiles(files: FileList | File[] | null) {
    if (submitting) return;
    if (!loaded) {
      notify("正在恢复本机资料，请稍后再投递");
      return;
    }
    if (!files) return;
    const next = collectAttachments(attachments, files, cloudActive, notify);
    setAttachments(next);
    if (input.current) input.current.value = "";
    textarea.current?.focus();
  }
  function fillSample() {
    setText(SAMPLE_TEXT);
    const blob = new Blob([SAMPLE_FILE], { type: "text/plain" });
    setAttachments([
      {
        id: crypto.randomUUID(),
        name: "课程要求.txt",
        size: blob.size,
        type: "text/plain",
        blob,
      },
    ]);
    textarea.current?.focus();
  }

  useImperativeHandle(ref, () => ({
    restore(draft) {
      setText(draft.text);
      setAttachments(draft.attachments);
    },
    fillSample,
    drop(data) {
      if (submitting) return;
      setDrag(false);
      if (!loaded) {
        notify("正在恢复本机资料，请稍后再投递");
        return;
      }
      void addFiles(data.files);
      const dropped =
        data.getData("text/plain") || data.getData("text/uri-list");
      if (dropped) setText((t) => t + (t ? "\n" : "") + dropped);
      if (!data.files.length && !dropped)
        notify("来源应用没有提供可读取内容；请粘贴文字/截图，或保存文件后拖入");
    },
  }));
  return (
    <section
      className={`bucket-composer ${drag ? "is-dragging" : ""}`}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setDrag(false);
      }}
    >
      {dropVisible && (
        <div className={"bucket-drop-hint" + (!drag ? " is-leaving" : "")}>
          <ArrowDown size={25} />
          <span>松手，放进桶里。</span>
        </div>
      )}
      {loadError && (
        <div className="startup-error" role="alert">
          <p>本机资料暂未读入，原有内容保留。{loadError}</p>
          <button type="button" onClick={onReload}>
            重新读取本机资料
          </button>
        </div>
      )}
      <textarea
        ref={textarea}
        autoFocus={matchMedia("(hover: hover) and (pointer: fine)").matches}
        aria-label="往桶里放入内容"
        placeholder={"一句话、一个文件、一个念头…"}
        value={text}
        maxLength={60000}
        disabled={!loaded || submitting}
        onChange={(e) => setText(e.target.value)}
        onPaste={(e) => {
          if (e.clipboardData.files.length) {
            e.preventDefault();
            void addFiles(e.clipboardData.files);
            const pasted = e.clipboardData.getData("text/plain");
            if (pasted) setText((t) => t + (t ? "\n" : "") + pasted);
          }
        }}
        onKeyDown={(e) => {
          if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
            e.preventDefault();
            void submit();
          }
        }}
      />
      {!!attachments.length && (
        <div className="bucket-attachments">
          {attachments.map((a) => (
            <span className="attachment-chip" key={a.id}>
              <AttachmentPreview attachment={a} />
              <Paperclip size={12} />
              <span>{a.name}</span>
              <button
                disabled={submitting}
                aria-label={`移除 ${a.name}`}
                onClick={() =>
                  setAttachments(attachments.filter((item) => item.id !== a.id))
                }
              >
                <X size={12} />
              </button>
            </span>
          ))}
        </div>
      )}
      <div className="bucket-composer-bottom">
        <button
          className="bucket-attach"
          onClick={() => input.current?.click()}
          disabled={!loaded || submitting}
          aria-label="添加文件"
        >
          <Paperclip size={18} />
          <span>放个文件</span>
        </button>
        <input
          type="file"
          multiple
          hidden
          ref={input}
          onChange={(e) => void addFiles(e.target.files)}
        />
        <button
          className="bucket-primary bucket-send"
          aria-label="丢进去"
          disabled={
            !loaded || submitting || (!text.trim() && !attachments.length)
          }
          onClick={() => void submit()}
        >
          {submitting ? (
            <LoaderCircle size={17} className="bucket-spin" />
          ) : (
            <ArrowDown size={17} />
          )}
          喂！
        </button>
      </div>
    </section>
  );
});
function AttachmentPreview({ attachment }: { attachment: Attachment }) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    if (!/\.(png|jpe?g|gif|webp)$/i.test(attachment.name)) return;
    let active = true,
      next = "";
    void readAttachmentBlob(attachment)
      .then((blob) => {
        if (!active || !blob) return;
        next = URL.createObjectURL(blob);
        setUrl(next);
      })
      .catch(() => {});
    return () => {
      active = false;
      if (next) URL.revokeObjectURL(next);
    };
  }, [attachment]);
  return url ? (
    <img
      src={url}
      alt={`已接收 ${attachment.name}`}
      style={{ width: 48, height: 48, objectFit: "cover", borderRadius: 8 }}
    />
  ) : null;
}
