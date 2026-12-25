import NextLink from "next/link";
import React from "react";

import { outfit } from "@pno/lib/chakra-theme";

import {
  AlertDialog,
  AlertDialogBody,
  AlertDialogContent,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogOverlay,
  Badge,
  Box,
  Button,
  Divider,
  Drawer,
  DrawerBody,
  DrawerCloseButton,
  DrawerContent,
  DrawerHeader,
  DrawerOverlay,
  Flex,
  FormControl,
  FormLabel,
  Grid,
  HStack,
  Heading,
  Icon,
  IconButton,
  Image,
  Input,
  InputGroup,
  InputLeftElement,
  Popover,
  PopoverArrow,
  PopoverBody,
  PopoverContent,
  PopoverTrigger,
  Select,
  Spinner,
  Stack,
  Text,
  Textarea,
  Tooltip,
  VStack,
  useBreakpointValue,
  useColorModeValue,
  useDisclosure,
  useToast,
} from "@chakra-ui/react";

import {
  IconAdjustments,
  IconBold,
  IconBook2,
  IconCheck,
  IconChecklist,
  IconCloudOff,
  IconCode,
  IconColumns2,
  IconEdit,
  IconEye,
  IconFileText,
  IconH2,
  IconH3,
  IconItalic,
  IconLayoutSidebar,
  IconListTree,
  IconLock,
  IconMathFunction,
  IconNote,
  IconPencil,
  IconPhoto,
  IconPin,
  IconPinFilled,
  IconPlus,
  IconSearch,
  IconTable,
  IconTrash,
  IconUpload,
  IconX,
} from "@tabler/icons-react";

import {
  HealthAtAGlanceStrip,
  SectionVisualBanner,
} from "../health/HealthVisualizations";
import { MarkdownGuideRenderer } from "../health/MarkdownGuideRenderer";
import type {
  JournalCategoryDto,
  JournalNoteDetail,
  JournalNoteSummary,
} from "./journal";
import {
  estimateReadingTimeMinutes,
  extractTocFromMarkdown,
  formatBlogDate,
  resolveCategoryColorScheme,
  slugifyHeading,
} from "./utils";

export interface JournalWorkspaceAppProps {
  authenticated: boolean;
  initialNotes: JournalNoteSummary[];
  initialCategories: JournalCategoryDto[];
  initialActiveNote: JournalNoteDetail | null;
  initialSlug?: string | null;
  notFoundSlug?: boolean;
}

type ViewMode = "read" | "split" | "write";
type SaveStatus = "idle" | "draft" | "saving" | "saved" | "error";

interface DraftState {
  id: string | null;
  title: string;
  markdownContent: string;
  slug: string;
  categoryId: string;
  tagsText: string;
  coverImageUrl: string | null;
  pinned: boolean;
  showHealthVisuals: boolean;
  createdAt: string;
  updatedAt: string;
}

interface MarkdownSectionChunk {
  id: string;
  title: string;
  markdown: string;
}

function splitMarkdownSections(markdown: string): {
  intro: string;
  sections: MarkdownSectionChunk[];
} {
  const lines = markdown.split(/\r?\n/);
  const introLines: string[] = [];
  const sections: MarkdownSectionChunk[] = [];
  let current: { title: string; id: string; lines: string[] } | null = null;

  for (const line of lines) {
    const h2Match = /^##\s+(.+)$/.exec(line.trim());
    if (h2Match && h2Match[1]) {
      const title = h2Match[1].trim();
      if (title.toLowerCase() === "table of contents" && !current) {
        introLines.push(line);
        continue;
      }
      if (current) {
        sections.push({
          id: current.id,
          title: current.title,
          markdown: current.lines.join("\n"),
        });
      }
      current = {
        title,
        id: slugifyHeading(title),
        lines: [line],
      };
    } else if (current) {
      current.lines.push(line);
    } else {
      introLines.push(line);
    }
  }

  if (current) {
    sections.push({
      id: current.id,
      title: current.title,
      markdown: current.lines.join("\n"),
    });
  }

  return { intro: introLines.join("\n"), sections };
}

function toDraft(note: JournalNoteDetail): DraftState {
  return {
    id: note.id,
    title: note.title,
    markdownContent: note.markdownContent,
    slug: note.slug,
    categoryId: note.category?.id ?? "",
    tagsText: note.tags.join(", "),
    coverImageUrl: note.coverImageUrl,
    pinned: note.pinned,
    showHealthVisuals: note.showHealthVisuals,
    createdAt: note.createdAt,
    updatedAt: note.updatedAt,
  };
}

function toEmptyDraft(): DraftState {
  const now = new Date().toISOString();
  return {
    id: null,
    title: "",
    markdownContent: "",
    slug: "",
    categoryId: "",
    tagsText: "",
    coverImageUrl: null,
    pinned: false,
    showHealthVisuals: false,
    createdAt: now,
    updatedAt: now,
  };
}

function toSummary(note: JournalNoteDetail): JournalNoteSummary {
  const { markdownContent: _m, toc: _t, ...summary } = note;
  return summary;
}

function derivePreviewTitle(title: string, markdown: string): string {
  if (title.trim()) return title.trim();
  for (const rawLine of markdown.replace(/\r\n/g, "\n").split("\n")) {
    const t = rawLine.trim();
    if (!t) continue;
    const stripped = t
      .replace(/^#{1,6}\s+/, "")
      .replace(/^[-*+]\s+/, "")
      .replace(/[`*_~]/g, "")
      .trim();
    if (stripped) return stripped.slice(0, 120);
  }
  return "Untitled";
}

function parseTagsText(tagsText: string): string[] {
  return tagsText
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);
}

const ACCEPTED_MD_EXTENSIONS = [".md", ".markdown", ".txt"];

function isMarkdownFile(file: File): boolean {
  const lower = file.name.toLowerCase();
  return (
    ACCEPTED_MD_EXTENSIONS.some((ext) => lower.endsWith(ext)) ||
    file.type === "text/markdown" ||
    file.type === "text/plain"
  );
}

export const JournalWorkspaceApp: React.FC<JournalWorkspaceAppProps> = ({
  authenticated,
  initialNotes,
  initialCategories,
  initialActiveNote,
  initialSlug,
  notFoundSlug,
}) => {
  const toast = useToast();
  const isDesktop = useBreakpointValue({ base: false, lg: true }) ?? true;

  const [notes, setNotes] = React.useState<JournalNoteSummary[]>(initialNotes);
  const [categories, setCategories] =
    React.useState<JournalCategoryDto[]>(initialCategories);
  const [activeDraft, setActiveDraft] = React.useState<DraftState | null>(() =>
    initialActiveNote ? toDraft(initialActiveNote) : null,
  );
  const [viewMode, setViewMode] = React.useState<ViewMode>(
    initialActiveNote ? "read" : "split",
  );
  const [saveStatus, setSaveStatus] = React.useState<SaveStatus>("idle");
  const [saveErrorText, setSaveErrorText] = React.useState<string>("");
  const [isLoadingNote, setIsLoadingNote] = React.useState(false);

  const [sidebarOpen, setSidebarOpen] = React.useState(true);
  const [searchQuery, setSearchQuery] = React.useState("");
  const [selectedCategoryId, setSelectedCategoryId] = React.useState<string>("all");
  const [showToc, setShowToc] = React.useState(false);

  const [newCategoryTitle, setNewCategoryTitle] = React.useState("");
  const [isMutatingCategory, setIsMutatingCategory] = React.useState(false);
  const [editingCategoryId, setEditingCategoryId] = React.useState<string | null>(
    null,
  );
  const [editingCategoryTitle, setEditingCategoryTitle] = React.useState("");

  const [isUploadingCover, setIsUploadingCover] = React.useState(false);
  const [isUploadingInlineImage, setIsUploadingInlineImage] =
    React.useState(false);
  const [isDeleting, setIsDeleting] = React.useState(false);
  const [isDraggingFile, setIsDraggingFile] = React.useState(false);

  const {
    isOpen: isMobileDrawerOpen,
    onOpen: onMobileDrawerOpen,
    onClose: onMobileDrawerClose,
  } = useDisclosure();
  const {
    isOpen: isDeleteOpen,
    onOpen: onDeleteOpen,
    onClose: onDeleteClose,
  } = useDisclosure();

  const cancelDeleteRef = React.useRef<HTMLButtonElement | null>(null);
  const textareaRef = React.useRef<HTMLTextAreaElement | null>(null);
  const inlineImageInputRef = React.useRef<HTMLInputElement | null>(null);
  const coverImageInputRef = React.useRef<HTMLInputElement | null>(null);
  const mdFileInputRef = React.useRef<HTMLInputElement | null>(null);
  const readScrollRef = React.useRef<HTMLDivElement | null>(null);

  const noteCacheRef = React.useRef<Map<string, JournalNoteDetail>>(
    initialActiveNote
      ? new Map([[initialActiveNote.id, initialActiveNote]])
      : new Map(),
  );
  const activeDraftRef = React.useRef<DraftState | null>(activeDraft);
  activeDraftRef.current = activeDraft;

  const isDirtyRef = React.useRef(false);
  const editVersionRef = React.useRef(0);
  const debounceTimerRef = React.useRef<number | null>(null);
  const saveSeqRef = React.useRef(0);
  const creatingPromiseRef = React.useRef<Promise<JournalNoteDetail | null> | null>(
    null,
  );

  // Colors
  const workspaceBg = useColorModeValue("white", "gray.900");
  const sidebarBg = useColorModeValue("gray.50", "gray.800");
  const borderColor = useColorModeValue("gray.200", "gray.700");
  const mutedColor = useColorModeValue("gray.600", "gray.400");
  const subtleHoverBg = useColorModeValue("gray.100", "whiteAlpha.100");
  const activeItemBg = useColorModeValue("blue.50", "rgba(66, 153, 225, 0.16)");
  const activeItemColor = useColorModeValue("blue.700", "blue.200");
  const paneBg = useColorModeValue("white", "gray.900");
  const previewBg = useColorModeValue("gray.50", "gray.800");
  const toolbarBg = useColorModeValue("white", "gray.900");

  React.useEffect(() => {
    if (notFoundSlug && initialSlug) {
      toast({
        title: "Note not found",
        description: `Could not find "${initialSlug}".`,
        status: "warning",
        duration: 3000,
      });
    }
  }, [notFoundSlug, initialSlug, toast]);

  const replaceBrowserUrl = React.useCallback((slug?: string | null) => {
    if (typeof window === "undefined") return;
    const nextPath = slug ? `/blog/${encodeURIComponent(slug)}` : "/blog";
    if (window.location.pathname !== nextPath) {
      window.history.replaceState(null, "", nextPath);
    }
  }, []);

  const upsertNoteInList = React.useCallback((note: JournalNoteDetail) => {
    const summary = toSummary(note);
    noteCacheRef.current.set(note.id, note);
    setNotes((prev) => {
      const rest = prev.filter((item) => item.id !== note.id);
      return [summary, ...rest].sort((a, b) => {
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
        return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
      });
    });
  }, []);

  const persistDraft = React.useCallback(
    async (draftToSave: DraftState): Promise<JournalNoteDetail | null> => {
      const hasContent =
        draftToSave.title.trim().length > 0 ||
        draftToSave.markdownContent.trim().length > 0;
      if (!draftToSave.id && !hasContent) {
        setSaveStatus("draft");
        return null;
      }

      const seq = ++saveSeqRef.current;
      const savedVersion = editVersionRef.current;
      setSaveStatus("saving");
      setSaveErrorText("");

      const tags = parseTagsText(draftToSave.tagsText);

      // Creating a brand-new note: serialize creation so concurrent debounce ticks never duplicate
      if (!draftToSave.id) {
        if (creatingPromiseRef.current) {
          return creatingPromiseRef.current;
        }
        const promise = (async () => {
          try {
            const res = await fetch("/api/blog/posts", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                ...(draftToSave.title.trim()
                  ? { title: draftToSave.title.trim() }
                  : {}),
                markdownContent: draftToSave.markdownContent,
                ...(draftToSave.categoryId
                  ? { categoryId: draftToSave.categoryId }
                  : {}),
                coverImageUrl: draftToSave.coverImageUrl,
                tags,
                pinned: draftToSave.pinned,
              }),
            });
            const data = (await res.json()) as {
              note?: JournalNoteDetail;
              error?: string;
            };
            if (!res.ok || !data.note) {
              throw new Error(data.error || "Failed to create note");
            }
            const created = data.note;
            upsertNoteInList(created);
            replaceBrowserUrl(created.slug);

            // Attach persisted id/slug without clobbering any newer text typed mid-flight
            setActiveDraft((current) => {
              if (!current || current.id !== null) return current;
              return {
                ...current,
                id: created.id,
                slug: created.slug,
                createdAt: created.createdAt,
                updatedAt: created.updatedAt,
              };
            });

            if (seq === saveSeqRef.current && savedVersion === editVersionRef.current) {
              isDirtyRef.current = false;
              setSaveStatus("saved");
            }
            return created;
          } catch (err) {
            const msg = err instanceof Error ? err.message : "Save failed";
            if (seq === saveSeqRef.current) {
              setSaveStatus("error");
              setSaveErrorText(msg);
            }
            return null;
          } finally {
            creatingPromiseRef.current = null;
          }
        })();
        creatingPromiseRef.current = promise;
        return promise;
      }

      try {
        const res = await fetch("/api/blog/posts", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id: draftToSave.id,
            title: draftToSave.title,
            markdownContent: draftToSave.markdownContent,
            ...(draftToSave.slug.trim() ? { slug: draftToSave.slug.trim() } : {}),
            categoryId: draftToSave.categoryId || null,
            coverImageUrl: draftToSave.coverImageUrl,
            tags,
            pinned: draftToSave.pinned,
          }),
        });
        const data = (await res.json()) as {
          note?: JournalNoteDetail;
          error?: string;
        };
        if (!res.ok || !data.note) {
          throw new Error(data.error || "Failed to save note");
        }
        const updated = data.note;
        upsertNoteInList(updated);
        if (activeDraftRef.current?.id === updated.id) {
          replaceBrowserUrl(updated.slug);
          setActiveDraft((current) =>
            current && current.id === updated.id
              ? {
                  ...current,
                  slug: updated.slug,
                  updatedAt: updated.updatedAt,
                }
              : current,
          );
        }
        if (seq === saveSeqRef.current && savedVersion === editVersionRef.current) {
          isDirtyRef.current = false;
          setSaveStatus("saved");
        }
        return updated;
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Save failed";
        if (seq === saveSeqRef.current) {
          setSaveStatus("error");
          setSaveErrorText(msg);
        }
        return null;
      }
    },
    [upsertNoteInList, replaceBrowserUrl],
  );

  const flushPendingSave = React.useCallback(async () => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    if (creatingPromiseRef.current) {
      await creatingPromiseRef.current;
    }
    const current = activeDraftRef.current;
    if (current && isDirtyRef.current) {
      await persistDraft(current);
    }
  }, [persistDraft]);

  const scheduleAutoSave = React.useCallback(
    (nextDraft: DraftState) => {
      isDirtyRef.current = true;
      const hasContent =
        nextDraft.title.trim().length > 0 ||
        nextDraft.markdownContent.trim().length > 0;
      if (!nextDraft.id && !hasContent) {
        isDirtyRef.current = false;
        setSaveStatus("draft");
        return;
      }

      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
      }
      setSaveStatus("saving");
      debounceTimerRef.current = window.setTimeout(() => {
        debounceTimerRef.current = null;
        void persistDraft(activeDraftRef.current ?? nextDraft);
      }, 600);
    },
    [persistDraft],
  );

  const updateDraftField = React.useCallback(
    (patch: Partial<DraftState>, immediate = false) => {
      editVersionRef.current += 1;
      setActiveDraft((prev) => {
        if (!prev) return prev;
        const next = { ...prev, ...patch };
        activeDraftRef.current = next;
        if (immediate) {
          if (debounceTimerRef.current !== null) {
            window.clearTimeout(debounceTimerRef.current);
            debounceTimerRef.current = null;
          }
          isDirtyRef.current = true;
          void persistDraft(next);
        } else {
          scheduleAutoSave(next);
        }
        return next;
      });
    },
    [persistDraft, scheduleAutoSave],
  );

  // Warn user if closing tab while an edit is still unsaved
  React.useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (isDirtyRef.current) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => {
      window.removeEventListener("beforeunload", handleBeforeUnload);
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
      }
    };
  }, []);

  const handleNewPage = React.useCallback(async () => {
    await flushPendingSave();
    const draft = toEmptyDraft();
    // Inherit selected sidebar category filter if user is viewing a specific category
    if (selectedCategoryId !== "all") {
      draft.categoryId = selectedCategoryId;
    }
    isDirtyRef.current = false;
    setActiveDraft(draft);
    setViewMode("split");
    setSaveStatus("draft");
    setSaveErrorText("");
    setShowToc(false);
    replaceBrowserUrl(null);
    onMobileDrawerClose();
    window.requestAnimationFrame(() => {
      textareaRef.current?.focus();
    });
  }, [flushPendingSave, selectedCategoryId, replaceBrowserUrl, onMobileDrawerClose]);

  const handleSelectNote = React.useCallback(
    async (noteId: string) => {
      if (activeDraftRef.current?.id === noteId) {
        onMobileDrawerClose();
        return;
      }
      await flushPendingSave();
      onMobileDrawerClose();
      setShowToc(false);

      const cached = noteCacheRef.current.get(noteId);
      if (cached) {
        isDirtyRef.current = false;
        setActiveDraft(toDraft(cached));
        setViewMode("read");
        setSaveStatus("saved");
        setSaveErrorText("");
        replaceBrowserUrl(cached.slug);
        readScrollRef.current?.scrollTo({ top: 0 });
        return;
      }

      setIsLoadingNote(true);
      try {
        const res = await fetch(
          `/api/blog/posts?id=${encodeURIComponent(noteId)}`,
        );
        const data = (await res.json()) as {
          note?: JournalNoteDetail;
          error?: string;
        };
        if (!res.ok || !data.note) {
          throw new Error(data.error || "Failed to load note");
        }
        noteCacheRef.current.set(data.note.id, data.note);
        isDirtyRef.current = false;
        setActiveDraft(toDraft(data.note));
        setViewMode("read");
        setSaveStatus("saved");
        setSaveErrorText("");
        replaceBrowserUrl(data.note.slug);
        readScrollRef.current?.scrollTo({ top: 0 });
      } catch (err) {
        toast({
          title: "Could not load note",
          description: err instanceof Error ? err.message : undefined,
          status: "error",
          duration: 3000,
        });
      } finally {
        setIsLoadingNote(false);
      }
    },
    [flushPendingSave, onMobileDrawerClose, replaceBrowserUrl, toast],
  );

  const handleDeleteNote = async () => {
    const current = activeDraftRef.current;
    if (!current || isDeleting) return;

    if (!current.id) {
      // Unsaved local draft
      isDirtyRef.current = false;
      setActiveDraft(null);
      setSaveStatus("idle");
      onDeleteClose();
      return;
    }

    setIsDeleting(true);
    try {
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      const res = await fetch("/api/blog/posts", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: current.id }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        throw new Error(data.error || "Failed to delete note");
      }

      const deletedId = current.id;
      noteCacheRef.current.delete(deletedId);
      isDirtyRef.current = false;
      const remaining = notes.filter((n) => n.id !== deletedId);
      setNotes(remaining);
      onDeleteClose();
      toast({
        title: "Page deleted",
        status: "success",
        duration: 2000,
      });

      if (remaining[0]) {
        await handleSelectNote(remaining[0].id);
      } else {
        setActiveDraft(null);
        setSaveStatus("idle");
        replaceBrowserUrl(null);
      }
    } catch (err) {
      toast({
        title: "Could not delete page",
        description: err instanceof Error ? err.message : undefined,
        status: "error",
        duration: 3500,
      });
    } finally {
      setIsDeleting(false);
    }
  };

  // Image upload to Cloudflare R2
  const uploadImageFile = async (file: File): Promise<string> => {
    const allowed = [
      "image/png",
      "image/jpeg",
      "image/webp",
      "image/gif",
      "image/avif",
    ];
    if (!allowed.includes(file.type)) {
      throw new Error("Supported formats: PNG, JPEG, WEBP, GIF, AVIF.");
    }
    if (file.size > 6 * 1024 * 1024) {
      throw new Error("Image must be 6 MB or smaller.");
    }

    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () =>
        typeof reader.result === "string"
          ? resolve(reader.result)
          : reject(new Error("Could not read image."));
      reader.onerror = () => reject(new Error("Could not read image."));
      reader.readAsDataURL(file);
    });

    const res = await fetch("/api/blog/upload-image", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ dataUrl, filename: file.name || "image.png" }),
    });
    const data = (await res.json()) as { url?: string; error?: string };
    if (!res.ok || !data.url) {
      throw new Error(data.error || "Image upload failed");
    }
    return data.url;
  };

  const insertSnippet = (before: string, after = "", placeholder = "") => {
    const el = textareaRef.current;
    const currentText = activeDraftRef.current?.markdownContent ?? "";
    if (!el) {
      updateDraftField({
        markdownContent: `${currentText}${before}${placeholder}${after}`,
      });
      return;
    }
    const start = el.selectionStart ?? currentText.length;
    const end = el.selectionEnd ?? currentText.length;
    const selected = currentText.slice(start, end) || placeholder;
    const next =
      currentText.slice(0, start) +
      before +
      selected +
      after +
      currentText.slice(end);
    updateDraftField({ markdownContent: next });
    window.requestAnimationFrame(() => {
      el.focus();
      const cursorStart = start + before.length;
      el.setSelectionRange(cursorStart, cursorStart + selected.length);
    });
  };

  const handleInlineImageUpload = async (file: File) => {
    if (isUploadingInlineImage) return;
    setIsUploadingInlineImage(true);
    try {
      const url = await uploadImageFile(file);
      const cleanAlt =
        file.name
          .replace(/\.[^.]+$/, "")
          .replace(/[\[\]]/g, "")
          .trim() || "image";
      insertSnippet(`\n![${cleanAlt}](${url})\n`);
      toast({ title: "Image uploaded", status: "success", duration: 2000 });
    } catch (err) {
      toast({
        title: "Image upload failed",
        description: err instanceof Error ? err.message : undefined,
        status: "error",
        duration: 3500,
      });
    } finally {
      setIsUploadingInlineImage(false);
    }
  };

  const handleCoverUpload = async (file: File) => {
    if (isUploadingCover) return;
    setIsUploadingCover(true);
    try {
      const url = await uploadImageFile(file);
      updateDraftField({ coverImageUrl: url }, true);
      toast({ title: "Cover updated", status: "success", duration: 2000 });
    } catch (err) {
      toast({
        title: "Cover upload failed",
        description: err instanceof Error ? err.message : undefined,
        status: "error",
        duration: 3500,
      });
    } finally {
      setIsUploadingCover(false);
    }
  };

  const handleImportMarkdown = async (file: File) => {
    if (!isMarkdownFile(file)) {
      toast({
        title: "Unsupported file",
        description: "Choose a .md, .markdown, or .txt file.",
        status: "warning",
        duration: 2500,
      });
      return;
    }
    const raw = (await file.text()).replace(/\r\n/g, "\n");
    const firstH1 = /^#\s+(.+)$/m.exec(raw);
    const derivedTitle =
      activeDraftRef.current?.title.trim() ||
      firstH1?.[1]?.trim() ||
      file.name.replace(/\.(md|markdown|txt)$/i, "");
    updateDraftField({
      title: derivedTitle,
      markdownContent: raw,
    });
    toast({ title: `Imported ${file.name}`, status: "success", duration: 2000 });
  };

  // Category CRUD
  const handleCreateCategory = async () => {
    const clean = newCategoryTitle.trim();
    if (!clean || isMutatingCategory) return;
    setIsMutatingCategory(true);
    try {
      const res = await fetch("/api/blog/categories", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: clean }),
      });
      const data = (await res.json()) as {
        category?: JournalCategoryDto;
        error?: string;
      };
      if (!res.ok || !data.category) {
        throw new Error(data.error || "Failed to create group");
      }
      const cat = data.category;
      setCategories((prev) =>
        prev.some((c) => c.id === cat.id)
          ? prev
          : [...prev, cat].sort((a, b) => a.title.localeCompare(b.title)),
      );
      setNewCategoryTitle("");
      if (activeDraftRef.current) {
        updateDraftField({ categoryId: cat.id }, true);
      }
      toast({ title: `Group "${cat.title}" ready`, status: "success", duration: 2000 });
    } catch (err) {
      toast({
        title: "Could not create group",
        description: err instanceof Error ? err.message : undefined,
        status: "error",
        duration: 3000,
      });
    } finally {
      setIsMutatingCategory(false);
    }
  };

  const handleRenameCategory = async (catId: string) => {
    const clean = editingCategoryTitle.trim();
    if (!clean || isMutatingCategory) return;
    setIsMutatingCategory(true);
    try {
      const res = await fetch("/api/blog/categories", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: catId, title: clean }),
      });
      const data = (await res.json()) as {
        category?: JournalCategoryDto;
        error?: string;
      };
      if (!res.ok || !data.category) {
        throw new Error(data.error || "Failed to rename group");
      }
      const updatedCat = data.category;
      setCategories((prev) =>
        prev
          .map((c) => (c.id === catId ? { ...c, ...updatedCat } : c))
          .sort((a, b) => a.title.localeCompare(b.title)),
      );
      setNotes((prev) =>
        prev.map((n) =>
          n.category?.id === catId ? { ...n, category: updatedCat } : n,
        ),
      );
      setEditingCategoryId(null);
      setEditingCategoryTitle("");
    } catch (err) {
      toast({
        title: "Could not rename group",
        description: err instanceof Error ? err.message : undefined,
        status: "error",
        duration: 3000,
      });
    } finally {
      setIsMutatingCategory(false);
    }
  };

  const handleDeleteCategory = async (catId: string) => {
    if (isMutatingCategory) return;
    setIsMutatingCategory(true);
    try {
      const res = await fetch("/api/blog/categories", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: catId }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(data.error || "Failed to delete group");
      setCategories((prev) => prev.filter((c) => c.id !== catId));
      setNotes((prev) =>
        prev.map((n) =>
          n.category?.id === catId ? { ...n, category: null } : n,
        ),
      );
      if (selectedCategoryId === catId) setSelectedCategoryId("all");
      if (activeDraftRef.current?.categoryId === catId) {
        setActiveDraft((prev) =>
          prev ? { ...prev, categoryId: "" } : prev,
        );
      }
      toast({ title: "Group deleted", status: "info", duration: 2000 });
    } catch (err) {
      toast({
        title: "Could not delete group",
        description: err instanceof Error ? err.message : undefined,
        status: "error",
        duration: 3000,
      });
    } finally {
      setIsMutatingCategory(false);
    }
  };

  // Filtered sidebar lists
  const normalizedQuery = searchQuery.trim().toLowerCase();
  const filteredNotes = React.useMemo(() => {
    return notes.filter((n) => {
      if (
        selectedCategoryId !== "all" &&
        (n.category?.id ?? "uncategorized") !== selectedCategoryId
      ) {
        return false;
      }
      if (!normalizedQuery) return true;
      const haystack = [
        n.title,
        n.excerpt,
        n.category?.title ?? "",
        ...n.tags,
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(normalizedQuery);
    });
  }, [notes, selectedCategoryId, normalizedQuery]);

  const pinnedNotes = React.useMemo(
    () => filteredNotes.filter((n) => n.pinned),
    [filteredNotes],
  );
  const regularNotes = React.useMemo(
    () => filteredNotes.filter((n) => !n.pinned),
    [filteredNotes],
  );

  const activeCategory = React.useMemo(
    () =>
      activeDraft?.categoryId
        ? categories.find((c) => c.id === activeDraft.categoryId) ?? null
        : null,
    [activeDraft?.categoryId, categories],
  );
  const activeTags = React.useMemo(
    () => parseTagsText(activeDraft?.tagsText ?? ""),
    [activeDraft?.tagsText],
  );
  const activeToc = React.useMemo(
    () =>
      activeDraft?.markdownContent
        ? extractTocFromMarkdown(activeDraft.markdownContent)
        : [],
    [activeDraft?.markdownContent],
  );
  const activeMarkdownSplit = React.useMemo(
    () =>
      activeDraft?.markdownContent
        ? splitMarkdownSections(activeDraft.markdownContent)
        : null,
    [activeDraft?.markdownContent],
  );
  const activeReadTime = React.useMemo(
    () =>
      activeDraft?.markdownContent
        ? estimateReadingTimeMinutes(activeDraft.markdownContent)
        : 1,
    [activeDraft?.markdownContent],
  );

  // Unauthenticated view
  if (!authenticated) {
    return (
      <Flex
        minH="calc(100dvh - 80px)"
        align="center"
        justify="center"
        px={4}
        py={12}
      >
        <Box
          maxW="md"
          w="full"
          bg={workspaceBg}
          borderWidth="1.5px"
          borderColor={borderColor}
          rounded="2xl"
          p={{ base: 6, md: 8 }}
          textAlign="center"
          shadow="sm"
        >
          <Flex
            w={14}
            h={14}
            mx="auto"
            mb={4}
            rounded="2xl"
            bg={activeItemBg}
            align="center"
            justify="center"
          >
            <Icon as={IconLock} boxSize={7} color="blue.500" />
          </Flex>
          <Heading
            as="h1"
            fontFamily={outfit.style.fontFamily}
            fontSize="2xl"
            fontWeight={800}
            mb={2}
          >
            Private Journal &amp; Notes
          </Heading>
          <Text fontSize="sm" color={mutedColor} mb={6}>
            Sign in to open your personal Notion-style workspace with instant
            auto-save, Markdown live preview, and private notes.
          </Text>
          <Button
            as={NextLink}
            href="/auth/login?callbackUrl=/blog"
            colorScheme="blue"
            size="md"
            rounded="xl"
            fontWeight={700}
            w="full"
          >
            Sign in to continue
          </Button>
        </Box>
      </Flex>
    );
  }

  const renderSidebarRow = (note: JournalNoteSummary) => {
    const isActive = activeDraft?.id === note.id;
    const catColor = note.category
      ? resolveCategoryColorScheme(note.category.color)
      : "gray";

    return (
      <Flex
        key={note.id}
        as="button"
        type="button"
        w="full"
        textAlign="left"
        align="flex-start"
        gap={2.5}
        px={2.5}
        py={2}
        rounded="xl"
        bg={isActive ? activeItemBg : "transparent"}
        color={isActive ? activeItemColor : undefined}
        _hover={{ bg: isActive ? activeItemBg : subtleHoverBg }}
        transition="background-color 120ms ease"
        onClick={() => void handleSelectNote(note.id)}
      >
        <Icon
          as={note.pinned ? IconPinFilled : IconFileText}
          boxSize={4}
          mt="2px"
          flexShrink={0}
          color={note.pinned ? "orange.400" : isActive ? "blue.500" : "gray.400"}
        />
        <Box minW={0} flex={1}>
          <Text
            fontSize="sm"
            fontWeight={isActive ? 700 : 600}
            noOfLines={1}
            lineHeight={1.3}
          >
            {note.title || "Untitled"}
          </Text>
          <HStack spacing={1.5} mt={0.5} fontSize="2xs" color={mutedColor}>
            {note.category ? (
              <Badge
                colorScheme={catColor}
                variant="subtle"
                fontSize="2xs"
                px={1.5}
                py={0}
                rounded="md"
                textTransform="none"
                fontWeight={600}
                maxW="120px"
                isTruncated
              >
                {note.category.title}
              </Badge>
            ) : null}
            <Text isTruncated>{formatBlogDate(note.updatedAt)}</Text>
          </HStack>
        </Box>
      </Flex>
    );
  };

  const sidebarContent = (
    <Flex direction="column" h="full" bg={sidebarBg} overflow="hidden">
      {/* Sidebar Header */}
      <Flex
        px={3.5}
        pt={3.5}
        pb={2.5}
        align="center"
        justify="space-between"
        gap={2}
      >
        <HStack spacing={2} minW={0}>
          <Icon as={IconNote} boxSize={5} color="blue.500" />
          <Heading
            as="h2"
            fontFamily={outfit.style.fontFamily}
            fontSize="md"
            fontWeight={800}
            noOfLines={1}
          >
            Journal
          </Heading>
          <Badge
            colorScheme="gray"
            variant="subtle"
            rounded="full"
            fontSize="2xs"
            px={2}
          >
            {notes.length}
          </Badge>
        </HStack>

        <Tooltip label="New page (auto-saves when you type)">
          <IconButton
            aria-label="New page"
            icon={<IconPlus size={18} />}
            size="sm"
            colorScheme="blue"
            rounded="xl"
            onClick={() => void handleNewPage()}
          />
        </Tooltip>
      </Flex>

      {/* Search */}
      <Box px={3} pb={2}>
        <InputGroup size="sm">
          <InputLeftElement pointerEvents="none" color="gray.400">
            <IconSearch size={14} />
          </InputLeftElement>
          <Input
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search pages..."
            bg={paneBg}
            rounded="xl"
            borderColor={borderColor}
          />
        </InputGroup>
      </Box>

      {/* Group Filter Pills */}
      <Flex px={3} pb={2.5} gap={1.5} flexWrap="wrap" align="center">
        <Button
          size="xs"
          rounded="lg"
          variant={selectedCategoryId === "all" ? "solid" : "ghost"}
          colorScheme={selectedCategoryId === "all" ? "blue" : "gray"}
          onClick={() => setSelectedCategoryId("all")}
        >
          All
        </Button>
        {categories.map((cat) => {
          const active = selectedCategoryId === cat.id;
          return (
            <Button
              key={cat.id}
              size="xs"
              rounded="lg"
              variant={active ? "solid" : "ghost"}
              colorScheme={active ? resolveCategoryColorScheme(cat.color) : "gray"}
              onClick={() => setSelectedCategoryId(cat.id)}
              maxW="140px"
            >
              <Text as="span" isTruncated>
                {cat.title}
              </Text>
            </Button>
          );
        })}
      </Flex>

      <Divider borderColor={borderColor} />

      {/* Page List */}
      <Box flex={1} overflowY="auto" px={2} py={2.5}>
        {activeDraft && !activeDraft.id ? (
          <Flex
            align="center"
            gap={2.5}
            px={2.5}
            py={2}
            mb={1.5}
            rounded="xl"
            bg={activeItemBg}
            color={activeItemColor}
          >
            <Icon as={IconFileText} boxSize={4} flexShrink={0} color="blue.500" />
            <Box minW={0} flex={1}>
              <Text fontSize="sm" fontWeight={700} noOfLines={1}>
                {derivePreviewTitle(activeDraft.title, activeDraft.markdownContent)}
              </Text>
              <Text fontSize="2xs" opacity={0.75}>
                New draft
              </Text>
            </Box>
          </Flex>
        ) : null}

        {pinnedNotes.length > 0 ? (
          <Box mb={3}>
            <HStack px={2.5} pb={1} spacing={1.5}>
              <Icon as={IconPinFilled} boxSize={3} color="orange.400" />
              <Text
                fontSize="2xs"
                fontWeight={800}
                letterSpacing="wider"
                color={mutedColor}
                textTransform="uppercase"
              >
                Pinned
              </Text>
            </HStack>
            <VStack spacing={0.5} align="stretch">
              {pinnedNotes.map(renderSidebarRow)}
            </VStack>
          </Box>
        ) : null}

        {regularNotes.length > 0 ? (
          <Box>
            {pinnedNotes.length > 0 ? (
              <Text
                px={2.5}
                pb={1}
                fontSize="2xs"
                fontWeight={800}
                letterSpacing="wider"
                color={mutedColor}
                textTransform="uppercase"
              >
                Pages
              </Text>
            ) : null}
            <VStack spacing={0.5} align="stretch">
              {regularNotes.map(renderSidebarRow)}
            </VStack>
          </Box>
        ) : null}

        {filteredNotes.length === 0 && !(activeDraft && !activeDraft.id) ? (
          <Box px={3} py={8} textAlign="center">
            <Text fontSize="xs" color={mutedColor} mb={3}>
              {normalizedQuery || selectedCategoryId !== "all"
                ? "No matching pages."
                : "No pages yet."}
            </Text>
            <Button
              size="xs"
              colorScheme="blue"
              rounded="lg"
              leftIcon={<IconPlus size={14} />}
              onClick={() => void handleNewPage()}
            >
              New page
            </Button>
          </Box>
        ) : null}
      </Box>

      {/* Bottom Quick Action */}
      <Box p={3} borderTopWidth="1px" borderColor={borderColor}>
        <Button
          w="full"
          size="sm"
          variant="outline"
          bg={paneBg}
          borderColor={borderColor}
          rounded="xl"
          fontWeight={700}
          leftIcon={<IconPlus size={15} />}
          onClick={() => void handleNewPage()}
        >
          New page
        </Button>
      </Box>
    </Flex>
  );

  const renderSavePill = () => {
    if (!activeDraft) return null;
    if (saveStatus === "draft") {
      return (
        <Badge
          colorScheme="gray"
          variant="subtle"
          rounded="full"
          px={2.5}
          py={0.5}
          fontSize="2xs"
          textTransform="none"
        >
          Draft · type to save
        </Badge>
      );
    }
    if (saveStatus === "saving") {
      return (
        <Badge
          colorScheme="blue"
          variant="subtle"
          rounded="full"
          px={2.5}
          py={0.5}
          fontSize="2xs"
          textTransform="none"
        >
          <HStack spacing={1.5}>
            <Spinner size="xs" />
            <span>Saving...</span>
          </HStack>
        </Badge>
      );
    }
    if (saveStatus === "error") {
      return (
        <Tooltip label={saveErrorText || "Click to retry saving"}>
          <Button
            size="xs"
            colorScheme="red"
            variant="subtle"
            rounded="full"
            leftIcon={<IconCloudOff size={13} />}
            onClick={() => {
              if (activeDraftRef.current) {
                void persistDraft(activeDraftRef.current);
              }
            }}
          >
            Retry save
          </Button>
        </Tooltip>
      );
    }
    if (saveStatus === "saved") {
      return (
        <Badge
          colorScheme="green"
          variant="subtle"
          rounded="full"
          px={2.5}
          py={0.5}
          fontSize="2xs"
          textTransform="none"
        >
          <HStack spacing={1}>
            <Icon as={IconCheck} boxSize={3} />
            <span>Saved</span>
          </HStack>
        </Badge>
      );
    }
    return null;
  };

  const scrollToHeading = (id: string) => {
    const el = document.getElementById(id);
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  };

  return (
    <Flex
      h="calc(100dvh - 80px)"
      w="full"
      bg={workspaceBg}
      borderTopWidth="1px"
      borderColor={borderColor}
      overflow="hidden"
    >
      {/* Hidden File Inputs */}
      <input
        ref={inlineImageInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif,image/avif"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) void handleInlineImageUpload(f);
        }}
      />
      <input
        ref={coverImageInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif,image/avif"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) void handleCoverUpload(f);
        }}
      />
      <input
        ref={mdFileInputRef}
        type="file"
        accept=".md,.markdown,.txt,text/markdown,text/plain"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) void handleImportMarkdown(f);
        }}
      />

      {/* Desktop Sidebar */}
      {isDesktop && sidebarOpen ? (
        <Box
          w="280px"
          flexShrink={0}
          h="full"
          borderRightWidth="1px"
          borderColor={borderColor}
        >
          {sidebarContent}
        </Box>
      ) : null}

      {/* Mobile Sidebar Drawer */}
      <Drawer
        isOpen={isMobileDrawerOpen}
        placement="left"
        onClose={onMobileDrawerClose}
        size="xs"
      >
        <DrawerOverlay />
        <DrawerContent bg={sidebarBg}>
          <DrawerCloseButton zIndex={2} />
          <DrawerHeader srOnly>Journal pages</DrawerHeader>
          <DrawerBody p={0}>{sidebarContent}</DrawerBody>
        </DrawerContent>
      </Drawer>

      {/* Main Right Pane */}
      <Flex direction="column" flex={1} minW={0} h="full" overflow="hidden">
        {/* Top Page Toolbar */}
        <Flex
          px={{ base: 3, md: 5 }}
          py={2.5}
          bg={toolbarBg}
          borderBottomWidth="1px"
          borderColor={borderColor}
          align="center"
          justify="space-between"
          gap={2}
          flexShrink={0}
          flexWrap="wrap"
        >
          <HStack spacing={2} minW={0}>
            <Tooltip
              label={
                isDesktop
                  ? sidebarOpen
                    ? "Hide sidebar"
                    : "Show sidebar"
                  : "Browse pages"
              }
            >
              <IconButton
                aria-label="Toggle sidebar"
                icon={<IconLayoutSidebar size={18} />}
                size="sm"
                variant="ghost"
                rounded="lg"
                onClick={() =>
                  isDesktop
                    ? setSidebarOpen((v) => !v)
                    : onMobileDrawerOpen()
                }
              />
            </Tooltip>
            {renderSavePill()}
          </HStack>

          {activeDraft ? (
            <HStack spacing={1.5} flexWrap="wrap">
              {/* 3-mode segmented switcher */}
              <HStack
                spacing={0.5}
                p={0.5}
                rounded="xl"
                bg={previewBg}
                borderWidth="1px"
                borderColor={borderColor}
              >
                <Button
                  size="xs"
                  rounded="lg"
                  variant={viewMode === "read" ? "solid" : "ghost"}
                  colorScheme={viewMode === "read" ? "blue" : "gray"}
                  leftIcon={<IconEye size={13} />}
                  onClick={() => setViewMode("read")}
                >
                  Read
                </Button>
                <Button
                  size="xs"
                  rounded="lg"
                  variant={viewMode === "split" ? "solid" : "ghost"}
                  colorScheme={viewMode === "split" ? "blue" : "gray"}
                  leftIcon={<IconColumns2 size={13} />}
                  onClick={() => {
                    setViewMode("split");
                    window.requestAnimationFrame(() =>
                      textareaRef.current?.focus(),
                    );
                  }}
                >
                  Split
                </Button>
                <Button
                  size="xs"
                  rounded="lg"
                  variant={viewMode === "write" ? "solid" : "ghost"}
                  colorScheme={viewMode === "write" ? "blue" : "gray"}
                  leftIcon={<IconEdit size={13} />}
                  onClick={() => {
                    setViewMode("write");
                    window.requestAnimationFrame(() =>
                      textareaRef.current?.focus(),
                    );
                  }}
                >
                  Write
                </Button>
              </HStack>

              {viewMode === "read" && activeToc.length > 0 ? (
                <Tooltip label="Table of Contents">
                  <IconButton
                    aria-label="Toggle table of contents"
                    icon={<IconListTree size={16} />}
                    size="sm"
                    variant={showToc ? "solid" : "ghost"}
                    colorScheme={showToc ? "blue" : "gray"}
                    rounded="lg"
                    onClick={() => setShowToc((v) => !v)}
                  />
                </Tooltip>
              ) : null}

              <Tooltip label={activeDraft.pinned ? "Unpin page" : "Pin page"}>
                <IconButton
                  aria-label={activeDraft.pinned ? "Unpin page" : "Pin page"}
                  icon={
                    activeDraft.pinned ? (
                      <IconPinFilled size={16} />
                    ) : (
                      <IconPin size={16} />
                    )
                  }
                  size="sm"
                  variant={activeDraft.pinned ? "subtle" : "ghost"}
                  colorScheme={activeDraft.pinned ? "orange" : "gray"}
                  rounded="lg"
                  onClick={() =>
                    updateDraftField({ pinned: !activeDraft.pinned }, true)
                  }
                />
              </Tooltip>

              {/* Page Properties Popover */}
              <Popover placement="bottom-end" isLazy>
                <PopoverTrigger>
                  <IconButton
                    aria-label="Page settings"
                    icon={<IconAdjustments size={16} />}
                    size="sm"
                    variant="ghost"
                    rounded="lg"
                  />
                </PopoverTrigger>
                <PopoverContent w="310px" rounded="2xl" shadow="lg">
                  <PopoverArrow />
                  <PopoverBody p={4}>
                    <VStack spacing={3.5} align="stretch">
                      <FormControl size="sm">
                        <FormLabel fontSize="xs" fontWeight={700} mb={1}>
                          Group
                        </FormLabel>
                        <Select
                          size="sm"
                          rounded="lg"
                          value={activeDraft.categoryId}
                          onChange={(e) =>
                            updateDraftField(
                              { categoryId: e.target.value },
                              true,
                            )
                          }
                        >
                          <option value="">No group</option>
                          {categories.map((cat) => (
                            <option key={cat.id} value={cat.id}>
                              {cat.title}
                            </option>
                          ))}
                        </Select>

                        {/* Quick Create Group */}
                        <HStack mt={2} spacing={1.5}>
                          <Input
                            size="xs"
                            rounded="md"
                            placeholder="New group name..."
                            value={newCategoryTitle}
                            onChange={(e) => setNewCategoryTitle(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.preventDefault();
                                void handleCreateCategory();
                              }
                            }}
                          />
                          <Button
                            size="xs"
                            colorScheme="blue"
                            rounded="md"
                            isLoading={isMutatingCategory}
                            onClick={() => void handleCreateCategory()}
                          >
                            Add
                          </Button>
                        </HStack>

                        {/* Manage Existing Groups */}
                        {categories.length > 0 ? (
                          <VStack
                            mt={2}
                            spacing={1}
                            align="stretch"
                            maxH="140px"
                            overflowY="auto"
                          >
                            {categories.map((cat) => (
                              <HStack key={cat.id} spacing={1} fontSize="xs">
                                {editingCategoryId === cat.id ? (
                                  <>
                                    <Input
                                      size="xs"
                                      rounded="md"
                                      value={editingCategoryTitle}
                                      onChange={(e) =>
                                        setEditingCategoryTitle(e.target.value)
                                      }
                                      onKeyDown={(e) => {
                                        if (e.key === "Enter") {
                                          e.preventDefault();
                                          void handleRenameCategory(cat.id);
                                        }
                                      }}
                                    />
                                    <IconButton
                                      aria-label="Confirm rename"
                                      icon={<IconCheck size={12} />}
                                      size="xs"
                                      colorScheme="green"
                                      onClick={() =>
                                        void handleRenameCategory(cat.id)
                                      }
                                    />
                                    <IconButton
                                      aria-label="Cancel rename"
                                      icon={<IconX size={12} />}
                                      size="xs"
                                      variant="ghost"
                                      onClick={() => setEditingCategoryId(null)}
                                    />
                                  </>
                                ) : (
                                  <>
                                    <Text flex={1} isTruncated color={mutedColor}>
                                      {cat.title}
                                    </Text>
                                    <IconButton
                                      aria-label={`Rename ${cat.title}`}
                                      icon={<IconPencil size={12} />}
                                      size="xs"
                                      variant="ghost"
                                      onClick={() => {
                                        setEditingCategoryId(cat.id);
                                        setEditingCategoryTitle(cat.title);
                                      }}
                                    />
                                    <IconButton
                                      aria-label={`Delete ${cat.title}`}
                                      icon={<IconTrash size={12} />}
                                      size="xs"
                                      variant="ghost"
                                      colorScheme="red"
                                      onClick={() =>
                                        void handleDeleteCategory(cat.id)
                                      }
                                    />
                                  </>
                                )}
                              </HStack>
                            ))}
                          </VStack>
                        ) : null}
                      </FormControl>

                      <FormControl>
                        <FormLabel fontSize="xs" fontWeight={700} mb={1}>
                          Tags (comma-separated)
                        </FormLabel>
                        <Input
                          size="sm"
                          rounded="lg"
                          placeholder="e.g. reflection, ideas, health"
                          value={activeDraft.tagsText}
                          onChange={(e) =>
                            updateDraftField({ tagsText: e.target.value })
                          }
                        />
                      </FormControl>

                      <FormControl>
                        <FormLabel fontSize="xs" fontWeight={700} mb={1}>
                          Cover Image
                        </FormLabel>
                        <HStack spacing={2}>
                          <Button
                            size="xs"
                            leftIcon={<IconUpload size={13} />}
                            rounded="lg"
                            isLoading={isUploadingCover}
                            onClick={() => coverImageInputRef.current?.click()}
                          >
                            {activeDraft.coverImageUrl ? "Change" : "Upload"}
                          </Button>
                          {activeDraft.coverImageUrl ? (
                            <Button
                              size="xs"
                              variant="ghost"
                              colorScheme="red"
                              rounded="lg"
                              onClick={() =>
                                updateDraftField({ coverImageUrl: null }, true)
                              }
                            >
                              Remove
                            </Button>
                          ) : null}
                        </HStack>
                      </FormControl>

                      {activeDraft.id ? (
                        <Text fontSize="2xs" color={mutedColor}>
                          Link: /blog/{activeDraft.slug}
                        </Text>
                      ) : null}
                    </VStack>
                  </PopoverBody>
                </PopoverContent>
              </Popover>

              <Tooltip label="Delete page">
                <IconButton
                  aria-label="Delete page"
                  icon={<IconTrash size={16} />}
                  size="sm"
                  variant="ghost"
                  colorScheme="red"
                  rounded="lg"
                  onClick={onDeleteOpen}
                />
              </Tooltip>
            </HStack>
          ) : null}
        </Flex>

        {/* Body Area */}
        {isLoadingNote ? (
          <Flex flex={1} align="center" justify="center">
            <Spinner size="lg" color="blue.500" />
          </Flex>
        ) : !activeDraft ? (
          <Flex flex={1} align="center" justify="center" p={6}>
            <Box textAlign="center" maxW="sm">
              <Icon as={IconBook2} boxSize={12} color="gray.300" mb={3} />
              <Heading
                as="h2"
                fontFamily={outfit.style.fontFamily}
                fontSize="xl"
                fontWeight={800}
                mb={2}
              >
                Start writing a note
              </Heading>
              <Text fontSize="sm" color={mutedColor} mb={5}>
                Click below to open a fresh blank page. Everything auto-saves as
                you type — no forms or modals.
              </Text>
              <Button
                colorScheme="blue"
                rounded="xl"
                fontWeight={700}
                leftIcon={<IconPlus size={16} />}
                onClick={() => void handleNewPage()}
              >
                New page
              </Button>
            </Box>
          </Flex>
        ) : viewMode === "read" ? (
          <Box ref={readScrollRef} flex={1} overflowY="auto" bg={paneBg}>
            <Box maxW="4xl" mx="auto" px={{ base: 4, md: 8 }} py={{ base: 5, md: 8 }}>
              {activeDraft.coverImageUrl ? (
                <Box
                  rounded="2xl"
                  overflow="hidden"
                  borderWidth="1px"
                  borderColor={borderColor}
                  mb={6}
                >
                  <Image
                    src={activeDraft.coverImageUrl}
                    alt={activeDraft.title || "Cover"}
                    w="full"
                    maxH="320px"
                    objectFit="cover"
                  />
                </Box>
              ) : null}

              <Stack spacing={3} mb={6}>
                <HStack spacing={2} flexWrap="wrap">
                  {activeDraft.pinned ? (
                    <Badge
                      colorScheme="orange"
                      variant="subtle"
                      rounded="full"
                      px={2.5}
                      py={0.5}
                      fontSize="2xs"
                    >
                      Pinned
                    </Badge>
                  ) : null}
                  {activeCategory ? (
                    <Badge
                      colorScheme={resolveCategoryColorScheme(activeCategory.color)}
                      variant="subtle"
                      rounded="full"
                      px={2.5}
                      py={0.5}
                      fontSize="2xs"
                    >
                      {activeCategory.title}
                    </Badge>
                  ) : null}
                  <Text fontSize="xs" color={mutedColor}>
                    Updated {formatBlogDate(activeDraft.updatedAt)} · {activeReadTime}{" "}
                    min read
                  </Text>
                </HStack>

                <Heading
                  as="h1"
                  fontFamily={outfit.style.fontFamily}
                  fontSize={{ base: "2xl", md: "3xl" }}
                  fontWeight={800}
                  lineHeight={1.25}
                >
                  {derivePreviewTitle(
                    activeDraft.title,
                    activeDraft.markdownContent,
                  )}
                </Heading>

                {activeTags.length > 0 ? (
                  <HStack spacing={1.5} flexWrap="wrap">
                    {activeTags.map((tag) => (
                      <Badge
                        key={tag}
                        colorScheme="gray"
                        variant="outline"
                        rounded="md"
                        fontSize="2xs"
                        px={2}
                        py={0.5}
                      >
                        {tag}
                      </Badge>
                    ))}
                  </HStack>
                ) : null}
              </Stack>

              {showToc && activeToc.length > 0 ? (
                <Box
                  mb={6}
                  p={4}
                  rounded="xl"
                  bg={previewBg}
                  borderWidth="1px"
                  borderColor={borderColor}
                >
                  <Text fontSize="xs" fontWeight={800} mb={2} color={mutedColor}>
                    Table of Contents
                  </Text>
                  <VStack align="stretch" spacing={0.5}>
                    {activeToc.map((item) => (
                      <Button
                        key={item.id}
                        size="xs"
                        variant="ghost"
                        justifyContent="flex-start"
                        pl={item.level === 3 ? 6 : 2}
                        fontWeight={item.level === 2 ? 700 : 500}
                        onClick={() => scrollToHeading(item.id)}
                      >
                        <Text as="span" isTruncated>
                          {item.title}
                        </Text>
                      </Button>
                    ))}
                  </VStack>
                </Box>
              ) : null}

              {activeDraft.showHealthVisuals ? (
                <Box mb={6}>
                  <HealthAtAGlanceStrip />
                </Box>
              ) : null}

              <Box className="blog-prose">
                {activeMarkdownSplit ? (
                  <>
                    {activeMarkdownSplit.intro ? (
                      <MarkdownGuideRenderer markdown={activeMarkdownSplit.intro} />
                    ) : null}
                    {activeMarkdownSplit.sections.map((sec, idx) => (
                      <Box key={`${sec.id}-${idx}`}>
                        {activeDraft.showHealthVisuals ? (
                          <SectionVisualBanner sectionId={sec.id} />
                        ) : null}
                        <MarkdownGuideRenderer markdown={sec.markdown} />
                      </Box>
                    ))}
                  </>
                ) : (
                  <Text color={mutedColor} fontStyle="italic">
                    Empty page. Switch to Split or Write to start typing.
                  </Text>
                )}
              </Box>
            </Box>
          </Box>
        ) : (
          /* Split or Write mode */
          <Flex direction="column" flex={1} minH={0} overflow="hidden">
            {/* Formatting Toolbar */}
            <Flex
              px={{ base: 3, md: 5 }}
              py={1.5}
              borderBottomWidth="1px"
              borderColor={borderColor}
              bg={previewBg}
              align="center"
              gap={1}
              overflowX="auto"
              flexShrink={0}
            >
              <Tooltip label="Heading 2">
                <IconButton
                  aria-label="H2"
                  icon={<IconH2 size={15} />}
                  size="xs"
                  variant="ghost"
                  onClick={() => insertSnippet("\n## ", "\n", "Heading")}
                />
              </Tooltip>
              <Tooltip label="Heading 3">
                <IconButton
                  aria-label="H3"
                  icon={<IconH3 size={15} />}
                  size="xs"
                  variant="ghost"
                  onClick={() => insertSnippet("\n### ", "\n", "Subheading")}
                />
              </Tooltip>
              <Tooltip label="Bold">
                <IconButton
                  aria-label="Bold"
                  icon={<IconBold size={15} />}
                  size="xs"
                  variant="ghost"
                  onClick={() => insertSnippet("**", "**", "bold")}
                />
              </Tooltip>
              <Tooltip label="Italic">
                <IconButton
                  aria-label="Italic"
                  icon={<IconItalic size={15} />}
                  size="xs"
                  variant="ghost"
                  onClick={() => insertSnippet("*", "*", "italic")}
                />
              </Tooltip>
              <Tooltip label="Checklist">
                <IconButton
                  aria-label="Checklist"
                  icon={<IconChecklist size={15} />}
                  size="xs"
                  variant="ghost"
                  onClick={() => insertSnippet("\n- [ ] ", "", "Task")}
                />
              </Tooltip>
              <Tooltip label="Code block">
                <IconButton
                  aria-label="Code"
                  icon={<IconCode size={15} />}
                  size="xs"
                  variant="ghost"
                  onClick={() => insertSnippet("\n```\n", "\n```\n", "code")}
                />
              </Tooltip>
              <Tooltip label="Math">
                <IconButton
                  aria-label="Math"
                  icon={<IconMathFunction size={15} />}
                  size="xs"
                  variant="ghost"
                  onClick={() => insertSnippet("$", "$", "x^2")}
                />
              </Tooltip>
              <Tooltip label="Table">
                <IconButton
                  aria-label="Table"
                  icon={<IconTable size={15} />}
                  size="xs"
                  variant="ghost"
                  onClick={() =>
                    insertSnippet(
                      "\n| Col 1 | Col 2 |\n| --- | --- |\n| ",
                      " | Value |\n",
                      "Value",
                    )
                  }
                />
              </Tooltip>
              <Divider orientation="vertical" h="18px" mx={1} />
              <Tooltip label="Upload image to R2 (or paste image directly)">
                <IconButton
                  aria-label="Insert image"
                  icon={<IconPhoto size={15} />}
                  size="xs"
                  variant="ghost"
                  isLoading={isUploadingInlineImage}
                  onClick={() => inlineImageInputRef.current?.click()}
                />
              </Tooltip>
              <Tooltip label="Import .md file">
                <IconButton
                  aria-label="Import markdown file"
                  icon={<IconUpload size={15} />}
                  size="xs"
                  variant="ghost"
                  onClick={() => mdFileInputRef.current?.click()}
                />
              </Tooltip>
            </Flex>

            <Grid
              templateColumns={
                viewMode === "split"
                  ? { base: "1fr", lg: "1fr 1fr" }
                  : "1fr"
              }
              flex={1}
              minH={0}
              overflow="hidden"
            >
              {/* Left Editor Pane */}
              <Flex
                direction="column"
                h="full"
                minH={0}
                overflowY="auto"
                bg={paneBg}
                borderRightWidth={viewMode === "split" ? { lg: "1px" } : 0}
                borderColor={isDraggingFile ? "blue.400" : borderColor}
                px={{ base: 4, md: 6 }}
                py={5}
                maxW={viewMode === "write" ? "4xl" : "full"}
                w="full"
                mx="auto"
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDraggingFile(true);
                }}
                onDragLeave={() => setIsDraggingFile(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setIsDraggingFile(false);
                  const f = e.dataTransfer.files?.[0];
                  if (!f) return;
                  if (f.type.startsWith("image/")) {
                    void handleInlineImageUpload(f);
                  } else {
                    void handleImportMarkdown(f);
                  }
                }}
              >
                <Input
                  variant="unstyled"
                  value={activeDraft.title}
                  onChange={(e) => updateDraftField({ title: e.target.value })}
                  placeholder={
                    activeDraft.markdownContent.trim()
                      ? derivePreviewTitle("", activeDraft.markdownContent)
                      : "Untitled (or just start writing below)"
                  }
                  fontFamily={outfit.style.fontFamily}
                  fontSize={{ base: "2xl", md: "3xl" }}
                  fontWeight={800}
                  mb={3}
                />

                <Textarea
                  ref={textareaRef}
                  variant="unstyled"
                  flex={1}
                  minH="420px"
                  resize="none"
                  fontFamily="mono"
                  fontSize="sm"
                  lineHeight={1.7}
                  placeholder="Write Markdown here... First line becomes the title automatically if left blank. Paste or drop images directly!"
                  value={activeDraft.markdownContent}
                  onChange={(e) =>
                    updateDraftField({ markdownContent: e.target.value })
                  }
                  onPaste={(e) => {
                    const imgItem = Array.from(e.clipboardData.items).find(
                      (item) => item.type.startsWith("image/"),
                    );
                    if (imgItem) {
                      const file = imgItem.getAsFile();
                      if (file) {
                        e.preventDefault();
                        void handleInlineImageUpload(file);
                      }
                    }
                  }}
                />
              </Flex>

              {/* Right Live Preview Pane (Split mode only) */}
              {viewMode === "split" ? (
                <Box
                  display={{ base: "none", lg: "block" }}
                  h="full"
                  overflowY="auto"
                  bg={previewBg}
                  px={{ base: 4, md: 6 }}
                  py={5}
                >
                  <Box
                    bg={paneBg}
                    borderWidth="1px"
                    borderColor={borderColor}
                    rounded="2xl"
                    p={{ base: 4, md: 6 }}
                    className="blog-prose"
                    minH="full"
                  >
                    <Heading
                      as="h1"
                      fontFamily={outfit.style.fontFamily}
                      fontSize="2xl"
                      fontWeight={800}
                      mb={4}
                    >
                      {derivePreviewTitle(
                        activeDraft.title,
                        activeDraft.markdownContent,
                      )}
                    </Heading>
                    {activeDraft.markdownContent.trim() ? (
                      <MarkdownGuideRenderer
                        markdown={activeDraft.markdownContent}
                      />
                    ) : (
                      <Text fontSize="sm" color={mutedColor} fontStyle="italic">
                        Live preview appears here as you type...
                      </Text>
                    )}
                  </Box>
                </Box>
              ) : null}
            </Grid>
          </Flex>
        )}
      </Flex>

      {/* Delete Confirm Dialog */}
      <AlertDialog
        isOpen={isDeleteOpen}
        leastDestructiveRef={cancelDeleteRef}
        onClose={onDeleteClose}
      >
        <AlertDialogOverlay>
          <AlertDialogContent rounded="2xl">
            <AlertDialogHeader fontSize="lg" fontWeight={800}>
              Delete page
            </AlertDialogHeader>
            <AlertDialogBody fontSize="sm">
              Permanently delete &ldquo;
              {activeDraft
                ? derivePreviewTitle(
                    activeDraft.title,
                    activeDraft.markdownContent,
                  )
                : ""}
              &rdquo;? This cannot be undone.
            </AlertDialogBody>
            <AlertDialogFooter gap={2}>
              <Button ref={cancelDeleteRef} onClick={onDeleteClose} rounded="xl">
                Cancel
              </Button>
              <Button
                colorScheme="red"
                rounded="xl"
                isLoading={isDeleting}
                onClick={() => void handleDeleteNote()}
              >
                Delete
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialogOverlay>
      </AlertDialog>
    </Flex>
  );
};

export default JournalWorkspaceApp;
