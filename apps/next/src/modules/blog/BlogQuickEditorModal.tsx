import React from "react";

import { outfit } from "@pno/lib/chakra-theme";

import {
  Badge,
  Box,
  Button,
  Divider,
  Flex,
  FormControl,
  FormLabel,
  Grid,
  HStack,
  Icon,
  IconButton,
  Image,
  Input,
  Modal,
  ModalBody,
  ModalContent,
  ModalHeader,
  ModalOverlay,
  Popover,
  PopoverArrow,
  PopoverBody,
  PopoverContent,
  PopoverTrigger,
  Select,
  Stack,
  Switch,
  Tab,
  TabList,
  Tabs,
  Text,
  Textarea,
  Tooltip,
  useColorModeValue,
  useDisclosure,
  useToast,
} from "@chakra-ui/react";

import {
  IconAdjustments,
  IconBold,
  IconCheck,
  IconChecklist,
  IconCode,
  IconDeviceFloppy,
  IconEye,
  IconH2,
  IconH3,
  IconInfoCircle,
  IconItalic,
  IconMathFunction,
  IconPencil,
  IconPhoto,
  IconPlus,
  IconTable,
  IconTrash,
  IconUpload,
  IconX,
} from "@tabler/icons-react";

import { MarkdownGuideRenderer } from "../health/MarkdownGuideRenderer";
import { getSanityImageUrl } from "./image";
import type { BlogPostDetail } from "./types";

interface CategoryOption {
  id: string;
  title: string;
  slug: string;
  color: string;
}

export interface BlogQuickEditorModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialPost?: BlogPostDetail | null;
  onSaved: (result: { id: string; slug: string }) => void;
}

interface StoredDraft {
  title: string;
  markdownContent: string;
  slug: string;
  excerpt: string;
  tagsText: string;
  featured: boolean;
  categoryId: string;
  coverImageAssetId?: string | null;
  coverImageUrl?: string | null;
  updatedAt: number;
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

function getDraftStorageKey(postId?: string | null): string {
  return `pno:blog-draft:${postId || "new"}`;
}

export const BlogQuickEditorModal: React.FC<BlogQuickEditorModalProps> = ({
  isOpen,
  onClose,
  initialPost,
  onSaved,
}) => {
  const toast = useToast();
  const isEditing = Boolean(initialPost?.id);
  const draftKey = getDraftStorageKey(initialPost?.id);

  const [title, setTitle] = React.useState("");
  const [markdownContent, setMarkdownContent] = React.useState("");
  const [slug, setSlug] = React.useState("");
  const [excerpt, setExcerpt] = React.useState("");
  const [tagsText, setTagsText] = React.useState("");
  const [featured, setFeatured] = React.useState(false);
  const [categoryId, setCategoryId] = React.useState("");
  const [coverImageUrl, setCoverImageUrl] = React.useState<string | null>(null);
  const [coverImageAssetId, setCoverImageAssetId] = React.useState<
    string | null | undefined
  >(undefined);
  const [isUploadingCover, setIsUploadingCover] = React.useState(false);
  const [isUploadingInlineImage, setIsUploadingInlineImage] =
    React.useState(false);

  const [categories, setCategories] = React.useState<CategoryOption[]>([]);
  const [newCategoryTitle, setNewCategoryTitle] = React.useState("");
  const [isCreatingCategory, setIsCreatingCategory] = React.useState(false);
  const [editingCategoryId, setEditingCategoryId] = React.useState<
    string | null
  >(null);
  const [editingCategoryTitle, setEditingCategoryTitle] = React.useState("");
  const [isMutatingCategory, setIsMutatingCategory] = React.useState(false);

  const [isSaving, setIsSaving] = React.useState(false);
  const [hasLocalDraft, setHasLocalDraft] = React.useState(false);
  const [isDraggingFile, setIsDraggingFile] = React.useState(false);
  const [mobileTab, setMobileTab] = React.useState(0);

  const {
    isOpen: isCatPopoverOpen,
    onOpen: onCatPopoverOpen,
    onClose: onCatPopoverClose,
  } = useDisclosure();

  const titleInputRef = React.useRef<HTMLInputElement | null>(null);
  const textareaRef = React.useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = React.useRef<HTMLInputElement | null>(null);
  const inlineImageInputRef = React.useRef<HTMLInputElement | null>(null);
  const coverImageInputRef = React.useRef<HTMLInputElement | null>(null);
  const hydratedRef = React.useRef(false);
  const categoriesLoadedRef = React.useRef(false);
  const categoryTouchedRef = React.useRef(false);
  const baselineCategoryIdRef = React.useRef("");
  const restoredDraftCategoryIdRef = React.useRef<string | null>(null);

  const headerBg = useColorModeValue("white", "gray.900");
  const paneBg = useColorModeValue("gray.50", "gray.950");
  const editorBg = useColorModeValue("white", "gray.900");
  const previewCardBg = useColorModeValue("white", "gray.800");
  const borderColor = useColorModeValue("gray.200", "gray.700");
  const mutedColor = useColorModeValue("gray.600", "gray.400");

  const resetToInitialValues = React.useCallback(
    (cats: CategoryOption[]) => {
      categoryTouchedRef.current = false;
      restoredDraftCategoryIdRef.current = null;
      if (initialPost) {
        setTitle(initialPost.title);
        setMarkdownContent(initialPost.markdown ?? "");
        setSlug(initialPost.slug);
        setExcerpt(initialPost.excerpt);
        setTagsText(initialPost.tags.join(", "));
        setFeatured(initialPost.featured);
        const matchedCat = cats.find(
          (c) => c.slug === initialPost.category?.slug,
        );
        const nextCatId = matchedCat?.id ?? "";
        baselineCategoryIdRef.current = nextCatId;
        setCategoryId(nextCatId);
        setCoverImageUrl(
          initialPost.coverImage
            ? getSanityImageUrl(initialPost.coverImage, 400)
            : null,
        );
        setCoverImageAssetId(undefined);
      } else {
        setTitle("");
        setMarkdownContent("");
        setSlug("");
        setExcerpt("");
        setTagsText("");
        setFeatured(false);
        const notesCat = cats.find((c) => c.slug === "notes");
        const nextCatId = notesCat?.id ?? cats[0]?.id ?? "";
        baselineCategoryIdRef.current = nextCatId;
        setCategoryId(nextCatId);
        setCoverImageUrl(null);
        setCoverImageAssetId(undefined);
      }
      setEditingCategoryId(null);
      setEditingCategoryTitle("");
      setHasLocalDraft(false);
    },
    [initialPost],
  );

  // Initialize fields synchronously when opened, then load categories without overwriting edits
  React.useEffect(() => {
    if (!isOpen) {
      hydratedRef.current = false;
      return;
    }

    let active = true;
    categoriesLoadedRef.current = false;
    resetToInitialValues([]);

    try {
      const rawDraft = window.localStorage.getItem(draftKey);
      if (rawDraft) {
        const parsed = JSON.parse(rawDraft) as Partial<StoredDraft>;
        if (
          typeof parsed.markdownContent === "string" ||
          typeof parsed.title === "string"
        ) {
          if (typeof parsed.title === "string") setTitle(parsed.title);
          if (typeof parsed.markdownContent === "string") {
            setMarkdownContent(parsed.markdownContent);
          }
          if (typeof parsed.slug === "string") setSlug(parsed.slug);
          if (typeof parsed.excerpt === "string") setExcerpt(parsed.excerpt);
          if (typeof parsed.tagsText === "string") setTagsText(parsed.tagsText);
          if (typeof parsed.featured === "boolean")
            setFeatured(parsed.featured);
          if (typeof parsed.categoryId === "string") {
            restoredDraftCategoryIdRef.current = parsed.categoryId;
            setCategoryId(parsed.categoryId);
          }
          if (
            parsed.coverImageAssetId === null ||
            typeof parsed.coverImageAssetId === "string"
          ) {
            setCoverImageAssetId(parsed.coverImageAssetId);
            setCoverImageUrl(
              typeof parsed.coverImageUrl === "string"
                ? parsed.coverImageUrl
                : null,
            );
          }
          setHasLocalDraft(true);
        }
      }
    } catch {
      // Ignore invalid localStorage payload
    }

    hydratedRef.current = true;

    const loadCategories = async () => {
      let fetchedCats: CategoryOption[] = [];
      let loadedOk = false;
      try {
        const res = await fetch("/api/blog/categories");
        if (res.ok) {
          const data = (await res.json()) as {
            categories?: CategoryOption[];
          };
          if (Array.isArray(data.categories)) {
            fetchedCats = data.categories;
            loadedOk = true;
          }
        }
      } catch {
        // Ignore category fetch error; user can still save
      }

      if (!active) return;
      setCategories(fetchedCats);
      categoriesLoadedRef.current = loadedOk;

      const resolvedBaselineCat = initialPost
        ? fetchedCats.find((c) => c.slug === initialPost.category?.slug)?.id ??
          ""
        : fetchedCats.find((c) => c.slug === "notes")?.id ??
          fetchedCats[0]?.id ??
          "";
      baselineCategoryIdRef.current = resolvedBaselineCat;

      if (restoredDraftCategoryIdRef.current !== null) {
        const draftCatId = restoredDraftCategoryIdRef.current;
        const draftValid =
          draftCatId === "" || fetchedCats.some((c) => c.id === draftCatId);
        if (!categoryTouchedRef.current) {
          if (draftValid) {
            setCategoryId(draftCatId);
          } else {
            setCategoryId(resolvedBaselineCat);
          }
        }
        return;
      }

      if (!categoryTouchedRef.current && loadedOk) {
        setCategoryId(resolvedBaselineCat);
      }
    };

    void loadCategories();

    return () => {
      active = false;
    };
  }, [isOpen, draftKey, initialPost, resetToInitialValues]);

  // Persist local draft only when dirty relative to initialPost / empty defaults
  React.useEffect(() => {
    if (!isOpen || !hydratedRef.current) return;

    const isDirty = initialPost
      ? title !== (initialPost.title ?? "") ||
        markdownContent !== (initialPost.markdown ?? "") ||
        slug !== (initialPost.slug ?? "") ||
        excerpt !== (initialPost.excerpt ?? "") ||
        tagsText !== (initialPost.tags ?? []).join(", ") ||
        featured !== Boolean(initialPost.featured) ||
        coverImageAssetId !== undefined ||
        (categoryTouchedRef.current &&
          categoryId !== baselineCategoryIdRef.current)
      : Boolean(
          title.trim() ||
            markdownContent.trim() ||
            slug.trim() ||
            excerpt.trim() ||
            tagsText.trim() ||
            featured ||
            coverImageAssetId !== undefined,
        );

    if (!isDirty) {
      try {
        window.localStorage.removeItem(draftKey);
      } catch {
        // Ignore
      }
      setHasLocalDraft(false);
      return;
    }

    const timer = window.setTimeout(() => {
      try {
        const payload: StoredDraft = {
          title,
          markdownContent,
          slug,
          excerpt,
          tagsText,
          featured,
          categoryId,
          coverImageAssetId,
          coverImageUrl,
          updatedAt: Date.now(),
        };
        window.localStorage.setItem(draftKey, JSON.stringify(payload));
        setHasLocalDraft(true);
      } catch {
        // Ignore storage quota errors
      }
    }, 350);

    return () => {
      window.clearTimeout(timer);
    };
  }, [
    isOpen,
    draftKey,
    initialPost,
    title,
    markdownContent,
    slug,
    excerpt,
    tagsText,
    featured,
    categoryId,
    coverImageAssetId,
    coverImageUrl,
  ]);

  const discardDraft = () => {
    try {
      window.localStorage.removeItem(draftKey);
    } catch {
      // Ignore
    }
    resetToInitialValues(categories);
    toast({
      title: "Draft discarded",
      status: "info",
      duration: 2000,
    });
  };

  const insertSnippet = (before: string, after = "", placeholder = "") => {
    const el = textareaRef.current;
    if (!el) {
      setMarkdownContent((prev) => `${prev}${before}${placeholder}${after}`);
      return;
    }
    const start = el.selectionStart ?? markdownContent.length;
    const end = el.selectionEnd ?? markdownContent.length;
    const selected = markdownContent.slice(start, end) || placeholder;
    const next =
      markdownContent.slice(0, start) +
      before +
      selected +
      after +
      markdownContent.slice(end);
    setMarkdownContent(next);
    window.requestAnimationFrame(() => {
      el.focus();
      const cursorStart = start + before.length;
      const cursorEnd = cursorStart + selected.length;
      el.setSelectionRange(cursorStart, cursorEnd);
    });
  };

  const loadMarkdownFile = async (file: File) => {
    if (!isMarkdownFile(file)) {
      toast({
        title: "Unsupported file",
        description: "Please choose a .md, .markdown, or .txt file.",
        status: "warning",
        duration: 3000,
      });
      return;
    }
    try {
      const raw = await file.text();
      const normalized = raw.replace(/\r\n/g, "\n");
      setMarkdownContent(normalized);
      if (!title.trim()) {
        const firstH1 = /^#\s+(.+)$/m.exec(normalized);
        const derivedTitle =
          firstH1?.[1]?.trim() ||
          file.name.replace(/\.(md|markdown|txt)$/i, "");
        if (derivedTitle) setTitle(derivedTitle);
      }
      toast({
        title: `Loaded ${file.name}`,
        status: "success",
        duration: 2000,
      });
    } catch {
      toast({
        title: "Could not read file",
        status: "error",
        duration: 3000,
      });
    }
  };

  const uploadImageFile = async (
    file: File,
  ): Promise<{ assetId: string; url: string }> => {
    const allowed = [
      "image/png",
      "image/jpeg",
      "image/webp",
      "image/gif",
      "image/avif",
    ];
    if (!allowed.includes(file.type)) {
      throw new Error(
        "Unsupported image type. Use PNG, JPEG, WEBP, GIF, or AVIF.",
      );
    }
    if (file.size > 6 * 1024 * 1024) {
      throw new Error("Image must be 6 MB or smaller.");
    }

    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === "string") {
          resolve(reader.result);
        } else {
          reject(new Error("Could not read image data."));
        }
      };
      reader.onerror = () => reject(new Error("Could not read image data."));
      reader.readAsDataURL(file);
    });

    const res = await fetch("/api/blog/upload-image", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ dataUrl, filename: file.name || "image.png" }),
    });
    const data = (await res.json()) as {
      assetId?: string;
      url?: string;
      error?: string;
    };
    if (!res.ok || !data.assetId || !data.url) {
      throw new Error(data.error || "Image upload failed");
    }
    return { assetId: data.assetId, url: data.url };
  };

  const insertInlineImage = async (file: File) => {
    if (isUploadingInlineImage) return;
    setIsUploadingInlineImage(true);
    try {
      const { url } = await uploadImageFile(file);
      const cleanAlt =
        file.name
          .replace(/\.[^.]+$/, "")
          .replace(/[\[\]]/g, "")
          .trim() || "image";
      insertSnippet(`\n![${cleanAlt}](${url})\n`);
      toast({
        title: "Image uploaded & inserted",
        status: "success",
        duration: 2000,
      });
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

  const handleCoverImageUpload = async (file: File) => {
    if (isUploadingCover) return;
    setIsUploadingCover(true);
    try {
      const { assetId, url } = await uploadImageFile(file);
      setCoverImageAssetId(assetId);
      setCoverImageUrl(url);
      toast({
        title: "Cover image ready",
        status: "success",
        duration: 2000,
      });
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

  const handleRenameCategory = async (catId: string) => {
    const clean = editingCategoryTitle.trim();
    if (clean.length < 2 || isMutatingCategory) return;
    setIsMutatingCategory(true);
    try {
      const res = await fetch("/api/blog/categories", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: catId, title: clean }),
      });
      const data = (await res.json()) as {
        category?: CategoryOption;
        error?: string;
      };
      if (!res.ok || !data.category) {
        throw new Error(data.error || "Failed to rename category");
      }
      const updatedCat = data.category;
      setCategories((prev) =>
        prev
          .map((c) => (c.id === catId ? updatedCat : c))
          .sort((a, b) => a.title.localeCompare(b.title)),
      );
      setEditingCategoryId(null);
      setEditingCategoryTitle("");
      toast({
        title: `Renamed to "${updatedCat.title}"`,
        status: "success",
        duration: 2000,
      });
    } catch (err) {
      toast({
        title: "Could not rename category",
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
      const data = (await res.json()) as { deleted?: boolean; error?: string };
      if (!res.ok) {
        throw new Error(data.error || "Failed to delete category");
      }
      setCategories((prev) => prev.filter((c) => c.id !== catId));
      if (categoryId === catId) {
        categoryTouchedRef.current = true;
        setCategoryId("");
      }
      if (editingCategoryId === catId) {
        setEditingCategoryId(null);
        setEditingCategoryTitle("");
      }
      toast({
        title: "Category deleted",
        status: "info",
        duration: 2000,
      });
    } catch (err) {
      toast({
        title: "Could not delete category",
        description: err instanceof Error ? err.message : undefined,
        status: "error",
        duration: 3500,
      });
    } finally {
      setIsMutatingCategory(false);
    }
  };

  const handleCreateCategory = async () => {
    const clean = newCategoryTitle.trim();
    if (clean.length < 2) return;
    setIsCreatingCategory(true);
    try {
      const res = await fetch("/api/blog/categories", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: clean }),
      });
      const data = (await res.json()) as {
        category?: CategoryOption;
        error?: string;
      };
      if (!res.ok || !data.category) {
        throw new Error(data.error || "Failed to create category");
      }
      const createdCat = data.category;
      setCategories((prev) => {
        if (prev.some((c) => c.id === createdCat.id)) return prev;
        return [...prev, createdCat].sort((a, b) =>
          a.title.localeCompare(b.title),
        );
      });
      categoryTouchedRef.current = true;
      setCategoryId(createdCat.id);
      setNewCategoryTitle("");
      onCatPopoverClose();
      toast({
        title: `Category "${createdCat.title}" ready`,
        status: "success",
        duration: 2000,
      });
    } catch (err) {
      toast({
        title: "Failed to create category",
        description: err instanceof Error ? err.message : undefined,
        status: "error",
        duration: 3000,
      });
    } finally {
      setIsCreatingCategory(false);
    }
  };

  const handleSave = React.useCallback(async () => {
    if (isSaving) return;
    const cleanTitle = title.trim();
    if (cleanTitle.length < 3) {
      toast({
        title: "Title too short",
        description: "Please enter at least 3 characters for the title.",
        status: "warning",
        duration: 3000,
      });
      titleInputRef.current?.focus();
      return;
    }
    if (!markdownContent.trim()) {
      toast({
        title: "Empty content",
        description: "Write some Markdown notes before saving.",
        status: "warning",
        duration: 3000,
      });
      textareaRef.current?.focus();
      return;
    }

    setIsSaving(true);
    try {
      const tags = tagsText
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean);

      const res = await fetch("/api/blog/posts", {
        method: isEditing ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(isEditing && initialPost ? { id: initialPost.id } : {}),
          title: cleanTitle,
          markdownContent,
          ...(slug.trim() ? { slug: slug.trim() } : {}),
          ...(excerpt.trim() ? { excerpt: excerpt.trim() } : {}),
          ...(isEditing
            ? categoriesLoadedRef.current || categoryTouchedRef.current
              ? { categoryId }
              : {}
            : categoryId
              ? { categoryId }
              : {}),
          ...(coverImageAssetId !== undefined ? { coverImageAssetId } : {}),
          tags,
          featured,
        }),
      });

      const data = (await res.json()) as {
        id?: string;
        slug?: string;
        error?: string;
      };
      if (!res.ok || !data.slug || !data.id) {
        throw new Error(data.error || "Failed to save note");
      }

      try {
        window.localStorage.removeItem(draftKey);
      } catch {
        // Ignore
      }
      setHasLocalDraft(false);

      toast({
        title: isEditing ? "Note updated & live" : "Quick Note published",
        status: "success",
        duration: 2500,
      });
      onSaved({ id: data.id, slug: data.slug });
      onClose();
    } catch (err) {
      toast({
        title: "Could not save note",
        description:
          err instanceof Error ? err.message : "Unexpected server error",
        status: "error",
        duration: 4000,
      });
    } finally {
      setIsSaving(false);
    }
  }, [
    isSaving,
    title,
    markdownContent,
    tagsText,
    isEditing,
    initialPost,
    slug,
    excerpt,
    categoryId,
    featured,
    coverImageAssetId,
    draftKey,
    onSaved,
    onClose,
    toast,
  ]);

  // Ctrl+S / Cmd+S save shortcut while modal is open
  React.useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void handleSave();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, handleSave]);

  const handleTextareaKeyDown = (
    e: React.KeyboardEvent<HTMLTextAreaElement>,
  ) => {
    if (e.key === "Tab") {
      e.preventDefault();
      insertSnippet("  ");
    }
  };

  const editorPane = (
    <Flex
      direction="column"
      h="full"
      minH={0}
      bg={editorBg}
      borderWidth="1.5px"
      borderColor={isDraggingFile ? "blue.400" : borderColor}
      rounded="2xl"
      overflow="hidden"
      onDragOver={(e) => {
        e.preventDefault();
        setIsDraggingFile(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setIsDraggingFile(false);
        }
      }}
      onDrop={(e) => {
        e.preventDefault();
        setIsDraggingFile(false);
        const file = e.dataTransfer.files?.[0];
        if (!file) return;
        if (file.type.startsWith("image/")) {
          void insertInlineImage(file);
        } else {
          void loadMarkdownFile(file);
        }
      }}
    >
      {/* Quick Snippet Toolbar */}
      <Flex
        px={3}
        py={2}
        borderBottomWidth="1px"
        borderColor={borderColor}
        align="center"
        justify="space-between"
        flexWrap="wrap"
        gap={1.5}
        bg={paneBg}
      >
        <HStack spacing={1} flexWrap="wrap">
          <Tooltip label="Heading 2">
            <IconButton
              aria-label="Insert H2"
              icon={<IconH2 size={16} />}
              size="xs"
              variant="ghost"
              onClick={() => insertSnippet("\n## ", "\n", "Section Title")}
            />
          </Tooltip>
          <Tooltip label="Heading 3">
            <IconButton
              aria-label="Insert H3"
              icon={<IconH3 size={16} />}
              size="xs"
              variant="ghost"
              onClick={() => insertSnippet("\n### ", "\n", "Subsection")}
            />
          </Tooltip>
          <Tooltip label="Bold">
            <IconButton
              aria-label="Insert Bold"
              icon={<IconBold size={15} />}
              size="xs"
              variant="ghost"
              onClick={() => insertSnippet("**", "**", "bold text")}
            />
          </Tooltip>
          <Tooltip label="Italic">
            <IconButton
              aria-label="Insert Italic"
              icon={<IconItalic size={15} />}
              size="xs"
              variant="ghost"
              onClick={() => insertSnippet("*", "*", "italic text")}
            />
          </Tooltip>
          <Tooltip label="Code Block">
            <IconButton
              aria-label="Insert Code Block"
              icon={<IconCode size={15} />}
              size="xs"
              variant="ghost"
              onClick={() =>
                insertSnippet("\n```ts\n", "\n```\n", "// code here")
              }
            />
          </Tooltip>
          <Tooltip label="Math Block ($$)">
            <IconButton
              aria-label="Insert Math Block"
              icon={<IconMathFunction size={15} />}
              size="xs"
              variant="ghost"
              onClick={() =>
                insertSnippet(
                  "\n$$\n",
                  "\n$$\n",
                  "\\text{A} \\rightarrow \\text{B}",
                )
              }
            />
          </Tooltip>
          <Tooltip label="Table">
            <IconButton
              aria-label="Insert Table"
              icon={<IconTable size={15} />}
              size="xs"
              variant="ghost"
              onClick={() =>
                insertSnippet(
                  "\n| Column 1 | Column 2 |\n| :--- | :--- |\n| ",
                  " | Value 2 |\n",
                  "Value 1",
                )
              }
            />
          </Tooltip>
          <Tooltip label="Checklist / Task">
            <IconButton
              aria-label="Insert Checklist Item"
              icon={<IconChecklist size={15} />}
              size="xs"
              variant="ghost"
              onClick={() => insertSnippet("\n- [ ] ", "\n", "Task item")}
            />
          </Tooltip>
          <Tooltip label="Callout Note">
            <IconButton
              aria-label="Insert Callout"
              icon={<IconInfoCircle size={15} />}
              size="xs"
              variant="ghost"
              onClick={() =>
                insertSnippet("\n> [!NOTE]\n> ", "\n", "Important note")
              }
            />
          </Tooltip>
        </HStack>

        <HStack spacing={2}>
          <input
            ref={inlineImageInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif,image/avif"
            style={{ display: "none" }}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void insertInlineImage(file);
              e.target.value = "";
            }}
          />
          <Tooltip label="Upload & Insert Image (or Paste Ctrl+V)">
            <Button
              size="xs"
              variant="outline"
              rounded="lg"
              leftIcon={<IconPhoto size={13} />}
              isLoading={isUploadingInlineImage}
              loadingText="Uploading..."
              onClick={() => inlineImageInputRef.current?.click()}
            >
              Image
            </Button>
          </Tooltip>
          <input
            ref={fileInputRef}
            type="file"
            accept=".md,.markdown,.txt,text/markdown,text/plain"
            style={{ display: "none" }}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void loadMarkdownFile(file);
              e.target.value = "";
            }}
          />
          <Button
            size="xs"
            variant="outline"
            rounded="lg"
            leftIcon={<IconUpload size={13} />}
            onClick={() => fileInputRef.current?.click()}
          >
            Import .md
          </Button>
        </HStack>
      </Flex>

      <Textarea
        ref={textareaRef}
        value={markdownContent}
        onChange={(e) => setMarkdownContent(e.target.value)}
        onKeyDown={handleTextareaKeyDown}
        onPaste={(e) => {
          const items = e.clipboardData?.items;
          if (!items) return;
          for (let i = 0; i < items.length; i += 1) {
            const item = items[i];
            if (item && item.type.startsWith("image/")) {
              const pastedFile = item.getAsFile();
              if (pastedFile) {
                e.preventDefault();
                void insertInlineImage(pastedFile);
                break;
              }
            }
          }
        }}
        placeholder="Write Markdown here, paste a screenshot (Ctrl+V), or drop a .md / image file..."
        flex="1"
        h="full"
        minH={{ base: "52dvh", lg: "auto" }}
        resize="none"
        border="none"
        rounded="none"
        p={{ base: 4, md: 5 }}
        fontFamily="mono"
        fontSize="sm"
        lineHeight={1.75}
        _focus={{ boxShadow: "none" }}
      />
    </Flex>
  );

  const previewPane = (
    <Box
      className="blog-prose"
      h="full"
      minH={0}
      overflowY="auto"
      bg={previewCardBg}
      borderWidth="1.5px"
      borderColor={borderColor}
      rounded="2xl"
      p={{ base: 5, md: 8 }}
    >
      {title.trim() ? (
        <Text
          fontFamily={outfit.style.fontFamily}
          fontSize={{ base: "2xl", md: "3xl" }}
          fontWeight={800}
          lineHeight={1.2}
          mb={4}
          pb={3}
          borderBottomWidth="1px"
          borderColor={borderColor}
        >
          {title.trim()}
        </Text>
      ) : null}

      {markdownContent.trim() ? (
        <MarkdownGuideRenderer markdown={markdownContent} />
      ) : (
        <Text fontSize="sm" color={mutedColor} fontStyle="italic">
          Live preview will appear here as you type Markdown or drop a{" "}
          <code>.md</code> file on the left.
        </Text>
      )}
    </Box>
  );

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      size="full"
      initialFocusRef={titleInputRef}
    >
      <ModalOverlay />
      <ModalContent
        bg={paneBg}
        display="flex"
        flexDirection="column"
        h="100dvh"
      >
        <ModalHeader
          bg={headerBg}
          borderBottomWidth="1px"
          borderColor={borderColor}
          px={{ base: 4, md: 6 }}
          py={3}
        >
          <Flex
            direction={{ base: "column", md: "row" }}
            align={{ base: "stretch", md: "center" }}
            justify="space-between"
            gap={3}
          >
            <HStack flex="1" spacing={3} minW={0}>
              <Input
                ref={titleInputRef}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Note or article title..."
                fontFamily={outfit.style.fontFamily}
                fontWeight={800}
                fontSize={{ base: "lg", md: "xl" }}
                variant="flushed"
                flex="1"
                minW={0}
              />
            </HStack>

            <HStack spacing={2} flexWrap="wrap" justify="flex-end">
              {hasLocalDraft ? (
                <HStack spacing={1.5}>
                  <Badge colorScheme="green" variant="subtle" rounded="md">
                    <HStack spacing={1}>
                      <Icon as={IconCheck} boxSize={3} />
                      <span>Draft saved</span>
                    </HStack>
                  </Badge>
                  <Button size="xs" variant="ghost" onClick={discardDraft}>
                    Reset
                  </Button>
                </HStack>
              ) : null}

              {/* Category Select + Inline Create */}
              <HStack spacing={1}>
                <Select
                  size="sm"
                  w="155px"
                  rounded="xl"
                  value={categoryId}
                  onChange={(e) => {
                    categoryTouchedRef.current = true;
                    setCategoryId(e.target.value);
                  }}
                  aria-label="Category"
                >
                  <option value="">
                    {isEditing &&
                    initialPost?.category?.title &&
                    categories.length === 0
                      ? initialPost.category.title
                      : "Notes (Default)"}
                  </option>
                  {categories.map((cat) => (
                    <option key={cat.id} value={cat.id}>
                      {cat.title}
                    </option>
                  ))}
                </Select>

                <Popover
                  placement="bottom-end"
                  isOpen={isCatPopoverOpen}
                  onOpen={onCatPopoverOpen}
                  onClose={onCatPopoverClose}
                >
                  <PopoverTrigger>
                    <IconButton
                      aria-label="Add new category"
                      icon={<IconPlus size={15} />}
                      size="sm"
                      variant="outline"
                      rounded="xl"
                    />
                  </PopoverTrigger>
                  <PopoverContent w="300px" rounded="xl">
                    <PopoverArrow />
                    <PopoverBody p={3}>
                      <Stack spacing={3}>
                        <Text fontSize="xs" fontWeight={700}>
                          New Category
                        </Text>
                        <HStack>
                          <Input
                            size="sm"
                            rounded="lg"
                            placeholder="Category name"
                            value={newCategoryTitle}
                            onChange={(e) =>
                              setNewCategoryTitle(e.target.value)
                            }
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                if (
                                  e.nativeEvent.isComposing ||
                                  e.keyCode === 229
                                ) {
                                  return;
                                }
                                e.preventDefault();
                                void handleCreateCategory();
                              }
                            }}
                          />
                          <Button
                            size="sm"
                            colorScheme="blue"
                            rounded="lg"
                            isLoading={isCreatingCategory}
                            onClick={() => void handleCreateCategory()}
                          >
                            Add
                          </Button>
                        </HStack>

                        {categories.length > 0 ? (
                          <>
                            <Divider />
                            <Text fontSize="xs" fontWeight={700}>
                              Manage Categories
                            </Text>
                            <Stack spacing={1.5} maxH="190px" overflowY="auto">
                              {categories.map((cat) => (
                                <Flex
                                  key={cat.id}
                                  align="center"
                                  justify="space-between"
                                  gap={1.5}
                                >
                                  {editingCategoryId === cat.id ? (
                                    <>
                                      <Input
                                        size="xs"
                                        rounded="md"
                                        value={editingCategoryTitle}
                                        onChange={(e) =>
                                          setEditingCategoryTitle(
                                            e.target.value,
                                          )
                                        }
                                        onKeyDown={(e) => {
                                          if (e.key === "Enter") {
                                            if (
                                              e.nativeEvent.isComposing ||
                                              e.keyCode === 229
                                            ) {
                                              return;
                                            }
                                            e.preventDefault();
                                            void handleRenameCategory(cat.id);
                                          }
                                        }}
                                      />
                                      <IconButton
                                        aria-label="Save category name"
                                        icon={<IconCheck size={13} />}
                                        size="xs"
                                        colorScheme="blue"
                                        isLoading={isMutatingCategory}
                                        onClick={() =>
                                          void handleRenameCategory(cat.id)
                                        }
                                      />
                                      <IconButton
                                        aria-label="Cancel rename"
                                        icon={<IconX size={13} />}
                                        size="xs"
                                        variant="ghost"
                                        onClick={() => {
                                          setEditingCategoryId(null);
                                          setEditingCategoryTitle("");
                                        }}
                                      />
                                    </>
                                  ) : (
                                    <>
                                      <Text
                                        fontSize="xs"
                                        noOfLines={1}
                                        flex="1"
                                      >
                                        {cat.title}
                                      </Text>
                                      <IconButton
                                        aria-label={`Rename ${cat.title}`}
                                        icon={<IconPencil size={13} />}
                                        size="xs"
                                        variant="ghost"
                                        onClick={() => {
                                          setEditingCategoryId(cat.id);
                                          setEditingCategoryTitle(cat.title);
                                        }}
                                      />
                                      <IconButton
                                        aria-label={`Delete ${cat.title}`}
                                        icon={<IconTrash size={13} />}
                                        size="xs"
                                        variant="ghost"
                                        colorScheme="red"
                                        isLoading={isMutatingCategory}
                                        onClick={() =>
                                          void handleDeleteCategory(cat.id)
                                        }
                                      />
                                    </>
                                  )}
                                </Flex>
                              ))}
                            </Stack>
                          </>
                        ) : null}
                      </Stack>
                    </PopoverBody>
                  </PopoverContent>
                </Popover>
              </HStack>

              {/* More Options Popover */}
              <Popover placement="bottom-end">
                <PopoverTrigger>
                  <Button
                    size="sm"
                    variant="outline"
                    rounded="xl"
                    leftIcon={<IconAdjustments size={15} />}
                  >
                    Options
                  </Button>
                </PopoverTrigger>
                <PopoverContent w="320px" rounded="xl">
                  <PopoverArrow />
                  <PopoverBody p={4}>
                    <Stack spacing={3}>
                      <FormControl>
                        <FormLabel fontSize="xs" mb={1}>
                          Slug (auto-generated if blank)
                        </FormLabel>
                        <Input
                          size="sm"
                          rounded="lg"
                          placeholder="e.g. my-quick-note"
                          value={slug}
                          onChange={(e) => setSlug(e.target.value)}
                        />
                      </FormControl>
                      <FormControl>
                        <FormLabel fontSize="xs" mb={1}>
                          Excerpt (auto-derived if blank)
                        </FormLabel>
                        <Textarea
                          size="sm"
                          rows={2}
                          rounded="lg"
                          placeholder="Short summary..."
                          value={excerpt}
                          onChange={(e) => setExcerpt(e.target.value)}
                        />
                      </FormControl>
                      <FormControl>
                        <FormLabel fontSize="xs" mb={1}>
                          Tags (comma-separated)
                        </FormLabel>
                        <Input
                          size="sm"
                          rounded="lg"
                          placeholder="habit, focus, python"
                          value={tagsText}
                          onChange={(e) => setTagsText(e.target.value)}
                        />
                      </FormControl>
                      <FormControl>
                        <FormLabel fontSize="xs" mb={1}>
                          Cover Image
                        </FormLabel>
                        <input
                          ref={coverImageInputRef}
                          type="file"
                          accept="image/png,image/jpeg,image/webp,image/gif,image/avif"
                          style={{ display: "none" }}
                          onChange={(e) => {
                            const file = e.target.files?.[0];
                            if (file) void handleCoverImageUpload(file);
                            e.target.value = "";
                          }}
                        />
                        {coverImageUrl ? (
                          <Stack spacing={2}>
                            <Image
                              src={coverImageUrl}
                              alt="Post cover preview"
                              maxH="120px"
                              w="full"
                              objectFit="cover"
                              rounded="lg"
                              borderWidth="1px"
                              borderColor={borderColor}
                            />
                            <HStack spacing={2}>
                              <Button
                                size="xs"
                                variant="outline"
                                rounded="lg"
                                leftIcon={<IconPhoto size={13} />}
                                isLoading={isUploadingCover}
                                onClick={() =>
                                  coverImageInputRef.current?.click()
                                }
                              >
                                Replace
                              </Button>
                              <Button
                                size="xs"
                                colorScheme="red"
                                variant="ghost"
                                rounded="lg"
                                leftIcon={<IconTrash size={13} />}
                                onClick={() => {
                                  setCoverImageUrl(null);
                                  setCoverImageAssetId(null);
                                }}
                              >
                                Remove
                              </Button>
                            </HStack>
                          </Stack>
                        ) : (
                          <Button
                            size="xs"
                            variant="outline"
                            rounded="lg"
                            leftIcon={<IconPhoto size={13} />}
                            isLoading={isUploadingCover}
                            loadingText="Uploading..."
                            onClick={() => coverImageInputRef.current?.click()}
                          >
                            Upload Cover
                          </Button>
                        )}
                      </FormControl>
                      <Divider />
                      <FormControl
                        display="flex"
                        alignItems="center"
                        justifyContent="space-between"
                      >
                        <FormLabel fontSize="xs" mb={0}>
                          Pin as Featured Post
                        </FormLabel>
                        <Switch
                          isChecked={featured}
                          onChange={(e) => setFeatured(e.target.checked)}
                        />
                      </FormControl>
                    </Stack>
                  </PopoverBody>
                </PopoverContent>
              </Popover>

              <Button
                size="sm"
                colorScheme="blue"
                rounded="xl"
                fontWeight={700}
                leftIcon={<IconDeviceFloppy size={16} />}
                isLoading={isSaving}
                loadingText="Saving..."
                onClick={() => void handleSave()}
              >
                Save (Ctrl+S)
              </Button>

              <IconButton
                aria-label="Close editor"
                icon={<IconX size={18} />}
                size="sm"
                variant="ghost"
                rounded="xl"
                onClick={onClose}
              />
            </HStack>
          </Flex>
        </ModalHeader>

        <ModalBody p={{ base: 3, md: 5 }} flex="1" minH={0} overflow="hidden">
          {/* Mobile Tab Switcher */}
          <Box display={{ base: "block", lg: "none" }} h="full">
            <Tabs
              index={mobileTab}
              onChange={setMobileTab}
              variant="soft-rounded"
              colorScheme="blue"
              size="sm"
              display="flex"
              flexDirection="column"
              h="full"
            >
              <TabList mb={3}>
                <Tab gap={1.5}>
                  <Icon as={IconPencil} boxSize={3.5} />
                  <span>Write</span>
                </Tab>
                <Tab gap={1.5}>
                  <Icon as={IconEye} boxSize={3.5} />
                  <span>Preview</span>
                </Tab>
              </TabList>
              <Box flex="1" minH={0}>
                {mobileTab === 0 ? editorPane : previewPane}
              </Box>
            </Tabs>
          </Box>

          {/* Desktop 50/50 Split-Screen */}
          <Grid
            display={{ base: "none", lg: "grid" }}
            templateColumns="1fr 1fr"
            gap={5}
            h="full"
            minH={0}
          >
            {editorPane}
            {previewPane}
          </Grid>
        </ModalBody>
      </ModalContent>
    </Modal>
  );
};
