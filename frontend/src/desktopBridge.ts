// Types for the desktop pywebview JS API bridge (`window.pywebview.api`).

export interface FileAssociationStatus {
  supported: boolean;
  status: "this_copy" | "other_copy" | "none";
  registered_path: string | null;
  current_path: string | null;
  auto_register: boolean;
}

declare global {
  interface Window {
    /** Desktop launcher bridge exposed by pywebview. */
    pywebview?: {
      api?: {
        get_file_association_status?: () => Promise<FileAssociationStatus>;
        set_auto_associate_psice?: (
          enabled: boolean,
        ) => Promise<FileAssociationStatus & { ok?: boolean }>;
        register_file_association?: () => Promise<FileAssociationStatus & { ok?: boolean }>;
        unregister_file_association?: () => Promise<FileAssociationStatus & { ok?: boolean }>;
        open_file_in_new_window?: (path: string) => Promise<boolean>;
      };
    };
  }
}
