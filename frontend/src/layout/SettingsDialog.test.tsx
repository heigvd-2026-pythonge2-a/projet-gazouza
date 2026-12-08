import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { FileAssociationStatus } from "../desktopBridge";

import { LOCALE_STORAGE_KEY, useLocaleStore } from "../i18n";
import {
  EXPORT_FORMAT_KEY,
  PLOT_EXPORT_BACKGROUND_KEY,
  PLOT_EXPORT_FORMAT_KEY,
  THEME_STORAGE_KEY,
  TRANSPARENT_EXPORT_KEY,
  usePreferencesStore,
  useThemeStore,
} from "../store";
import { SettingsDialog } from "./SettingsDialog";

beforeEach(() => {
  window.localStorage.clear();
  useThemeStore.setState({ theme: "light", chosen: false });
  usePreferencesStore.getState().reload();
});

afterEach(() => {
  delete window.pywebview;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("SettingsDialog (#520)", () => {
  const setup = (
    overrides: Partial<{
      resultsPosition: "bottom" | "right";
      onResultsPositionChange: (p: "bottom" | "right") => void;
      onResetLayout: () => void;
      onClose: () => void;
    }> = {},
  ) => {
    const props = {
      resultsPosition: "bottom" as const,
      onResultsPositionChange: vi.fn(),
      onResetLayout: vi.fn(),
      onClose: vi.fn(),
      ...overrides,
    };
    const rendered = render(<SettingsDialog {...props} />);
    return {
      ...props,
      ...rendered,
      dialog: screen.getByRole("dialog", { name: "Paramètres" }),
    };
  };

  it("navigates sections with keyboard and closes on Escape or backdrop click", async () => {
    const user = userEvent.setup();
    const opener = document.createElement("button");
    document.body.appendChild(opener);
    opener.focus();

    const { onClose, unmount } = setup();
    const displayTab = screen.getByRole("tab", { name: "Affichage" });
    expect(displayTab).toHaveFocus();
    expect(displayTab).toHaveAttribute("aria-selected", "true");

    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("tab", { name: "Disposition" })).toHaveFocus();
    expect(screen.getByRole("tab", { name: "Disposition" })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("tab", { name: "Export" })).toHaveFocus();

    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("tab", { name: "Langue" })).toHaveFocus();

    await user.keyboard("{Home}");
    expect(displayTab).toHaveFocus();

    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);

    await user.click(screen.getByTestId("settings-backdrop"));
    expect(onClose).toHaveBeenCalledTimes(2);

    unmount();
    expect(opener).toHaveFocus();
    opener.remove();
  });

  it("switches theme between Système, Clair and Bleu nuit and resets the section", async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      "matchMedia",
      vi.fn((q: string) => ({ matches: q.includes("dark") }) as MediaQueryList),
    );
    const { dialog } = setup();

    expect(within(dialog).getByRole("radio", { name: /Système/ })).toBeChecked();

    await user.click(within(dialog).getByRole("radio", { name: /Bleu nuit/ }));
    expect(useThemeStore.getState()).toMatchObject({ theme: "dark", chosen: true });
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe("dark");

    await user.click(within(dialog).getByRole("radio", { name: /Clair/ }));
    expect(useThemeStore.getState()).toMatchObject({ theme: "light", chosen: true });
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe("light");

    await user.click(within(dialog).getByRole("button", { name: "Réinitialiser cette section" }));
    expect(useThemeStore.getState()).toMatchObject({ theme: "dark", chosen: false });
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBeNull();
    expect(within(dialog).getByRole("radio", { name: /Système/ })).toBeChecked();
  });

  it("changes results position and triggers layout reset", async () => {
    const user = userEvent.setup();
    const { dialog, onResultsPositionChange, onResetLayout } = setup({
      resultsPosition: "bottom",
    });

    await user.click(within(dialog).getByRole("tab", { name: "Disposition" }));
    expect(within(dialog).getByRole("radio", { name: /En bas/ })).toBeChecked();

    await user.click(within(dialog).getByRole("radio", { name: /À droite/ }));
    expect(onResultsPositionChange).toHaveBeenCalledWith("right");

    await user.click(within(dialog).getByRole("button", { name: "Réinitialiser la disposition" }));
    expect(onResetLayout).toHaveBeenCalledOnce();
  });

  it("updates schematic and plot export defaults and resets the Export section", async () => {
    const user = userEvent.setup();
    const { dialog } = setup();

    await user.click(within(dialog).getByRole("tab", { name: "Export" }));
    const schematicGroup = within(dialog).getByRole("group", { name: "Schéma" });
    const plotGroup = within(dialog).getByRole("group", { name: "Courbes" });

    await user.click(within(schematicGroup).getByRole("radio", { name: "SVG" }));
    await user.click(within(schematicGroup).getByRole("checkbox", { name: /Fond transparent/ }));
    await user.click(within(plotGroup).getByRole("radio", { name: "SVG" }));
    await user.click(within(plotGroup).getByRole("radio", { name: "Transparent" }));

    expect(window.localStorage.getItem(EXPORT_FORMAT_KEY)).toBe("svg");
    expect(window.localStorage.getItem(TRANSPARENT_EXPORT_KEY)).toBe("true");
    expect(window.localStorage.getItem(PLOT_EXPORT_FORMAT_KEY)).toBe("svg");
    expect(window.localStorage.getItem(PLOT_EXPORT_BACKGROUND_KEY)).toBe("transparent");

    await user.click(within(dialog).getByRole("button", { name: "Réinitialiser cette section" }));
    expect(usePreferencesStore.getState()).toMatchObject({
      schematicExportFormat: "png",
      schematicExportTransparent: false,
      plotExportFormat: "png",
      plotExportBackground: "white",
    });
    expect(within(schematicGroup).getByRole("radio", { name: "PNG" })).toBeChecked();
    expect(
      within(schematicGroup).getByRole("checkbox", { name: /Fond transparent/ }),
    ).not.toBeChecked();
    expect(within(plotGroup).getByRole("radio", { name: "PNG" })).toBeChecked();
    expect(within(plotGroup).getByRole("radio", { name: "Fond blanc" })).toBeChecked();
  });

  it("switches language in the Langue tab and resets the section", async () => {
    const user = userEvent.setup();
    const { dialog } = setup();

    await user.click(within(dialog).getByRole("tab", { name: "Langue" }));
    expect(within(dialog).getByRole("radio", { name: "Français" })).toBeChecked();

    await user.click(within(dialog).getByRole("radio", { name: "English" }));
    expect(useLocaleStore.getState().locale).toBe("en");
    expect(window.localStorage.getItem(LOCALE_STORAGE_KEY)).toBe("en");
    expect(within(dialog).getByRole("heading", { name: "Settings" })).toBeInTheDocument();
    expect(within(dialog).getByRole("tab", { name: "Display" })).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Close" })).toBeInTheDocument();

    await user.click(within(dialog).getByRole("button", { name: "Reset this section" }));
    expect(useLocaleStore.getState().locale).toBe("fr");
    expect(window.localStorage.getItem(LOCALE_STORAGE_KEY)).toBeNull();
    expect(within(dialog).getByRole("heading", { name: "Paramètres" })).toBeInTheDocument();
    expect(within(dialog).getByRole("radio", { name: "Français" })).toBeChecked();
  });

  it("resets all sections on Tout réinitialiser while keeping psice.recovery", async () => {
    const user = userEvent.setup();
    window.localStorage.setItem("psice.recovery", '{"keep":true}');
    useThemeStore.getState().setMode("dark");
    usePreferencesStore.getState().setSchematicExportFormat("svg");
    usePreferencesStore.getState().setPlotExportBackground("transparent");

    const { dialog, onResetLayout } = setup();
    await user.click(within(dialog).getByRole("tab", { name: "Langue" }));
    await user.click(within(dialog).getByRole("radio", { name: "English" }));
    expect(window.localStorage.getItem(LOCALE_STORAGE_KEY)).toBe("en");

    await user.click(within(dialog).getByRole("button", { name: "Reset all" }));

    expect(useThemeStore.getState().chosen).toBe(false);
    expect(useLocaleStore.getState().locale).toBe("fr");
    expect(window.localStorage.getItem(LOCALE_STORAGE_KEY)).toBeNull();
    expect(within(dialog).getByRole("heading", { name: "Paramètres" })).toBeInTheDocument();
    expect(onResetLayout).toHaveBeenCalledOnce();
    expect(usePreferencesStore.getState()).toMatchObject({
      schematicExportFormat: "png",
      schematicExportTransparent: false,
      plotExportFormat: "png",
      plotExportBackground: "white",
    });
    expect(window.localStorage.getItem("psice.recovery")).toBe('{"keep":true}');
  });

  it("traps Tab and Shift+Tab inside the dialog (#552)", async () => {
    const user = userEvent.setup();
    const outside = document.createElement("button");
    outside.textContent = "Dehors";
    document.body.appendChild(outside);

    const { dialog, unmount } = setup();
    const closeIcon = within(dialog).getByRole("button", { name: "Fermer les paramètres" });
    const closeFooter = within(dialog).getByRole("button", { name: "Fermer" });

    closeFooter.focus();
    await user.tab();
    expect(closeIcon).toHaveFocus();

    await user.tab({ shift: true });
    expect(closeFooter).toHaveFocus();
    expect(outside).not.toHaveFocus();

    unmount();
    outside.remove();
  });

  describe("file association tab (#593)", () => {
    const assocStatus = (
      overrides: Partial<FileAssociationStatus> = {},
    ): FileAssociationStatus => ({
      supported: true,
      status: "none",
      registered_path: null,
      current_path: "C:\\Psice\\Psice.exe",
      auto_register: false,
      ...overrides,
    });

    it("hides the Fichiers tab when window.pywebview is absent", () => {
      const { dialog } = setup();
      expect(within(dialog).queryByRole("tab", { name: "Fichiers" })).not.toBeInTheDocument();
    });

    it("hides the Fichiers tab when get_file_association_status returns supported: false", async () => {
      const getStatus = vi.fn().mockResolvedValue(assocStatus({ supported: false }));
      window.pywebview = { api: { get_file_association_status: getStatus } };

      const { dialog } = setup();
      await waitFor(() => expect(getStatus).toHaveBeenCalledOnce());
      expect(within(dialog).queryByRole("tab", { name: "Fichiers" })).not.toBeInTheDocument();
    });

    it("renders status variants (this_copy, other_copy, none) and the UserChoice note", async () => {
      const user = userEvent.setup();
      const getStatus = vi.fn().mockResolvedValue(assocStatus({ status: "this_copy" }));
      window.pywebview = { api: { get_file_association_status: getStatus } };

      const first = setup();
      await user.click(await within(first.dialog).findByRole("tab", { name: "Fichiers" }));
      expect(
        within(first.dialog).getByText("Les fichiers .psice s'ouvrent avec cette copie de Psice."),
      ).toBeInTheDocument();
      expect(
        within(first.dialog).queryByRole("button", { name: "Associer à cette copie" }),
      ).not.toBeInTheDocument();
      expect(
        within(first.dialog).getByRole("button", { name: "Supprimer l'association" }),
      ).toBeInTheDocument();
      expect(within(first.dialog).getByText(/UserChoice/)).toBeInTheDocument();
      first.unmount();

      getStatus.mockResolvedValueOnce(
        assocStatus({ status: "other_copy", registered_path: "D:\\Other\\Psice.exe" }),
      );
      const second = setup();
      await user.click(await within(second.dialog).findByRole("tab", { name: "Fichiers" }));
      expect(
        within(second.dialog).getByText(
          "Les fichiers .psice sont associés à une autre copie (D:\\Other\\Psice.exe).",
        ),
      ).toBeInTheDocument();
      expect(
        within(second.dialog).getByRole("button", { name: "Associer à cette copie" }),
      ).toBeInTheDocument();
      expect(
        within(second.dialog).getByRole("button", { name: "Supprimer l'association" }),
      ).toBeInTheDocument();
      second.unmount();

      getStatus.mockResolvedValueOnce(assocStatus({ status: "none" }));
      const third = setup();
      await user.click(await within(third.dialog).findByRole("tab", { name: "Fichiers" }));
      expect(
        within(third.dialog).getByText("Aucune association enregistrée pour les fichiers .psice."),
      ).toBeInTheDocument();
      expect(
        within(third.dialog).getByRole("button", { name: "Associer à cette copie" }),
      ).toBeInTheDocument();
      expect(
        within(third.dialog).queryByRole("button", { name: "Supprimer l'association" }),
      ).not.toBeInTheDocument();
    });

    it("toggles auto_register and runs register/unregister actions", async () => {
      const user = userEvent.setup();
      const getStatus = vi
        .fn()
        .mockResolvedValue(assocStatus({ status: "none", auto_register: false }));
      const setAuto = vi
        .fn()
        .mockResolvedValue(assocStatus({ status: "none", auto_register: true }));
      const register = vi.fn().mockResolvedValue({
        ...assocStatus({ status: "this_copy", auto_register: true }),
        ok: true,
      });
      const unregister = vi
        .fn()
        .mockResolvedValue({ ...assocStatus({ status: "none", auto_register: true }), ok: true });

      window.pywebview = {
        api: {
          get_file_association_status: getStatus,
          set_auto_associate_psice: setAuto,
          register_file_association: register,
          unregister_file_association: unregister,
        },
      };

      const { dialog } = setup();
      await user.click(await within(dialog).findByRole("tab", { name: "Fichiers" }));

      const autoCheckbox = within(dialog).getByRole("checkbox", {
        name: "Associer automatiquement les fichiers .psice au démarrage",
      });
      expect(autoCheckbox).not.toBeChecked();
      await user.click(autoCheckbox);
      expect(setAuto).toHaveBeenCalledWith(true);
      await waitFor(() => expect(autoCheckbox).toBeChecked());

      await user.click(within(dialog).getByRole("button", { name: "Associer à cette copie" }));
      expect(register).toHaveBeenCalledOnce();
      expect(
        await within(dialog).findByText("Les fichiers .psice s'ouvrent avec cette copie de Psice."),
      ).toBeInTheDocument();

      await user.click(within(dialog).getByRole("button", { name: "Supprimer l'association" }));
      expect(unregister).toHaveBeenCalledOnce();
      expect(
        await within(dialog).findByText("Aucune association enregistrée pour les fichiers .psice."),
      ).toBeInTheDocument();
    });

    it("shows an error alert when set_auto_associate_psice, register or unregister fails", async () => {
      const user = userEvent.setup();
      const getStatus = vi
        .fn()
        .mockResolvedValue(assocStatus({ status: "other_copy", auto_register: false }));
      const setAuto = vi
        .fn()
        .mockResolvedValue({
          ...assocStatus({ status: "other_copy", auto_register: false }),
          ok: false,
        });
      const register = vi
        .fn()
        .mockResolvedValue({
          ...assocStatus({ status: "other_copy", auto_register: false }),
          ok: false,
        });
      const unregister = vi.fn().mockRejectedValue(new Error("registry failed"));

      window.pywebview = {
        api: {
          get_file_association_status: getStatus,
          set_auto_associate_psice: setAuto,
          register_file_association: register,
          unregister_file_association: unregister,
        },
      };

      const { dialog } = setup();
      await user.click(await within(dialog).findByRole("tab", { name: "Fichiers" }));

      const autoCheckbox = within(dialog).getByRole("checkbox", {
        name: "Associer automatiquement les fichiers .psice au démarrage",
      });
      await user.click(autoCheckbox);
      expect(
        await within(dialog).findByText(
          "Impossible de mettre à jour l'association des fichiers .psice.",
        ),
      ).toBeInTheDocument();
      expect(autoCheckbox).not.toBeChecked();

      await user.click(within(dialog).getByRole("button", { name: "Associer à cette copie" }));
      expect(
        await within(dialog).findByText(
          "Impossible de mettre à jour l'association des fichiers .psice.",
        ),
      ).toBeInTheDocument();

      await user.click(within(dialog).getByRole("button", { name: "Supprimer l'association" }));
      expect(
        await within(dialog).findByText(
          "Impossible de mettre à jour l'association des fichiers .psice.",
        ),
      ).toBeInTheDocument();
    });
  });
});
