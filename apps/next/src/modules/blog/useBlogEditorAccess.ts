import React from "react";

export interface BlogEditorAccessState {
  canEdit: boolean;
  writeConfigured: boolean;
  isLoading: boolean;
}

export function useBlogEditorAccess(): BlogEditorAccessState {
  const [state, setState] = React.useState<BlogEditorAccessState>({
    canEdit: false,
    writeConfigured: false,
    isLoading: true,
  });

  React.useEffect(() => {
    let active = true;
    const controller = new AbortController();

    fetch("/api/blog/editor-access", { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) return null;
        return (await res.json()) as {
          canEdit?: boolean;
          writeConfigured?: boolean;
        };
      })
      .then((data) => {
        if (!active) return;
        setState({
          canEdit: Boolean(data?.canEdit),
          writeConfigured: Boolean(data?.writeConfigured),
          isLoading: false,
        });
      })
      .catch(() => {
        if (!active) return;
        setState({
          canEdit: false,
          writeConfigured: false,
          isLoading: false,
        });
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, []);

  return state;
}
