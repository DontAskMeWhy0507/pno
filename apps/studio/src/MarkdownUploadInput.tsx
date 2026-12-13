import React from "react";
import { type StringInputProps, set, unset } from "sanity";

const ACCEPTED_EXTENSIONS = [".md", ".markdown", ".txt"];

function isMarkdownFile(file: File): boolean {
  const lower = file.name.toLowerCase();
  return (
    ACCEPTED_EXTENSIONS.some((ext) => lower.endsWith(ext)) ||
    file.type === "text/markdown" ||
    file.type === "text/plain"
  );
}

export function MarkdownUploadInput(props: StringInputProps) {
  const { onChange, renderDefault, readOnly } = props;
  const inputRef = React.useRef<HTMLInputElement | null>(null);
  const [isDragging, setIsDragging] = React.useState(false);
  const [statusMessage, setStatusMessage] = React.useState<string | null>(null);
  const [errorMessage, setErrorMessage] = React.useState<string | null>(null);

  const loadFile = React.useCallback(
    async (file: File) => {
      setErrorMessage(null);
      if (!isMarkdownFile(file)) {
        setErrorMessage("Please select a .md, .markdown, or .txt file.");
        return;
      }
      try {
        const text = await file.text();
        const normalized = text.replace(/\r\n/g, "\n");
        onChange(normalized.trim().length > 0 ? set(normalized) : unset());
        const lineCount = normalized.split("\n").length;
        setStatusMessage(`Loaded ${file.name} (${lineCount} lines)`);
      } catch (err) {
        setErrorMessage(
          err instanceof Error ? err.message : "Failed to read file.",
        );
      }
    },
    [onChange],
  );

  const handleFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (file) {
      void loadFile(file);
    }
    event.target.value = "";
  };

  const handleDrop = (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    setIsDragging(false);
    if (readOnly) return;
    const file = event.dataTransfer.files?.[0];
    if (file) {
      void loadFile(file);
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
      <div
        onDragOver={(e) => {
          e.preventDefault();
          if (!readOnly) setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={handleDrop}
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "10px",
          padding: "10px 14px",
          borderRadius: "6px",
          border: `1px dashed ${isDragging ? "#3b82f6" : "#64748b"}`,
          backgroundColor: isDragging
            ? "rgba(59, 130, 246, 0.1)"
            : "rgba(100, 116, 139, 0.08)",
        }}
      >
        <div style={{ fontSize: "13px", lineHeight: 1.4 }}>
          <strong>Import from .md file</strong> — drag &amp; drop a{" "}
          <code>.md</code> file here or choose a file to populate Markdown
          below.
          {statusMessage ? (
            <div style={{ color: "#16a34a", marginTop: "4px", fontWeight: 600 }}>
              {statusMessage}
            </div>
          ) : null}
          {errorMessage ? (
            <div style={{ color: "#ef4444", marginTop: "4px", fontWeight: 600 }}>
              {errorMessage}
            </div>
          ) : null}
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
          <input
            ref={inputRef}
            type="file"
            accept=".md,.markdown,.txt,text/markdown,text/plain"
            disabled={readOnly}
            onChange={handleFileChange}
            style={{ display: "none" }}
          />
          <button
            type="button"
            disabled={readOnly}
            onClick={() => inputRef.current?.click()}
            style={{
              padding: "6px 12px",
              borderRadius: "5px",
              border: "1px solid #475569",
              background: "#1e293b",
              color: "#f8fafc",
              fontSize: "12px",
              fontWeight: 600,
              cursor: readOnly ? "not-allowed" : "pointer",
            }}
          >
            Choose .md file
          </button>
        </div>
      </div>

      {renderDefault(props)}
    </div>
  );
}
