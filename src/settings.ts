import { App, Platform, PluginSettingTab, Setting } from "obsidian";
import type ArborPlugin from "./main";
import { ArborSettings } from "./types";
import {
  AUTOMATIC_THEME_ID,
  BUILT_IN_THEMES
} from "./theme";
import { clampZoomLevel, normalizeZoomBounds, MIN_ZOOM_LEVEL, MAX_ZOOM_LEVEL } from "./mobile";
import { normalizeOverviewOrientation } from "./overviewOrientation";

const ORIENTATION_OPTIONS = {
  horizontal: "Horizontal",
  "vertical-bottom-up": "Vertical — root at bottom",
  "vertical-top-down": "Vertical — root at top"
};

const ACTIVE_CARD_HEIGHT_OPTIONS = { bounded: "Limited height", content: "Fit content" };
const DROP_LABEL_SETTING = ["Show all drop labels", "Show Before and After when inserting beside a card. As child is always shown."] as const;
const CARD_VISIBILITY_CONTROLS = [
  ["currentColumnVisibility", "Current column visibility", "Brighten inactive cards in the same column as the active card."],
  ["otherColumnsVisibility", "Other columns visibility", "Brighten inactive cards in the surrounding Branch Editor columns."]
] as const;

type NumericSettingKey = "cardWidth" | "cardMinHeight" | "horizontalSpacing" | "verticalSpacing"
  | "zoomLevel" | "minZoomLevel" | "maxZoomLevel" | "previewSnippetLength"
  | typeof CARD_VISIBILITY_CONTROLS[number][0];

export function normalizeActiveCardHeightMode(value: unknown): ArborSettings["activeCardHeightMode"] {
  return value === "content" ? "content" : "bounded";
}

export function normalizeCardVisibility(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.min(100, Math.max(0, Math.round(value))) : 0;
}

type ArborSettingControl =
  | { type: "dropdown"; key: keyof ArborSettings; options: Record<string, string>; defaultValue?: string }
  | { type: "slider"; key: keyof ArborSettings; min: number; max: number; step: number; defaultValue?: number; displayFormat?: (value: number) => string }
  | { type: "toggle"; key: keyof ArborSettings; defaultValue?: boolean }
  | { type: "text"; key: keyof ArborSettings; placeholder?: string; defaultValue?: string };

interface ArborSettingDefinition {
  name: string;
  desc: string;
  control: ArborSettingControl;
}

export const DEFAULT_SETTINGS: ArborSettings = {
  layoutDirection: "ltr",
  overviewOrientation: "horizontal",
  branchOrientation: "horizontal",
  activeThemeId: AUTOMATIC_THEME_ID,
  customThemes: [],
  defaultPresentationMode: "editor",
  splitDirection: "vertical",
  cardWidth: 300,
  cardMinHeight: 120,
  activeCardHeightMode: "bounded",
  currentColumnVisibility: 0,
  otherColumnsVisibility: 0,
  horizontalSpacing: 20,
  verticalSpacing: 12,
  zoomLevel: 1,
  minZoomLevel: MIN_ZOOM_LEVEL,
  maxZoomLevel: MAX_ZOOM_LEVEL,
  previewSnippetLength: 220,
  dragAndDrop: true,
  showAllDropLabels: false,
  dimNonPathBlocks: false,
  enableCtrlWheelZoom: true,
  autoOpenManagedNotes: true,
  showBreadcrumb: true,
  showBreadcrumbFlow: true,
  breadcrumbLabelPreferredPrefix: "#",
  breadcrumbLabelFallback: "firstLine",
  liveLinearPreview: false
};

export class ArborSettingTab extends PluginSettingTab {
  constructor(app: App, private readonly plugin: ArborPlugin) {
    super(app, plugin);
  }

  getSettingDefinitions(): ArborSettingDefinition[] {
    const definitions: ArborSettingDefinition[] = [
      {
        name: "Theme",
        desc: "Follow the active Obsidian theme or select a built-in or custom Arbor preset.",
        control: {
          type: "dropdown",
          key: "activeThemeId",
          options: this.themeOptions(),
          defaultValue: DEFAULT_SETTINGS.activeThemeId
        }
      },
      {
        name: "Layout direction",
        desc: "Choose which side the root starts on. Text and Markdown stay unchanged.",
        control: {
          type: "dropdown",
          key: "layoutDirection",
          options: { ltr: "Left to right", rtl: "Right to left" },
          defaultValue: DEFAULT_SETTINGS.layoutDirection
        }
      },
      ...(["branchOrientation", "overviewOrientation"] as const).map(key => ({
        name: key === "branchOrientation" ? "Branch editor layout" : "Tree overview layout",
        desc: "Choose the default layout. Individual notes can save their own layout.",
        control: { type: "dropdown" as const, key, options: ORIENTATION_OPTIONS, defaultValue: DEFAULT_SETTINGS[key] }
      })),
      {
        name: "Default opening mode",
        desc: "Choose whether Arbor notes open in the branch editor or the full tree overview.",
        control: {
          type: "dropdown",
          key: "defaultPresentationMode",
          options: { editor: "Branch editor", overview: "Tree overview" },
          defaultValue: DEFAULT_SETTINGS.defaultPresentationMode
        }
      },
      {
        name: "Split direction",
        desc: "Choose where the branch view opens relative to the current note.",
        control: {
          type: "dropdown",
          key: "splitDirection",
          options: { vertical: "Vertical split", horizontal: "Horizontal split" },
          defaultValue: DEFAULT_SETTINGS.splitDirection
        }
      },
      this.sliderDefinition("Card width", "Card width in pixels.", "cardWidth", 220, 520, 10),
      this.sliderDefinition("Card minimum height", "Minimum card height in pixels.", "cardMinHeight", 80, 300, 10),
      {
        name: "Active card height",
        desc: "Branch editor: fit content scrolls the whole card in its column. Limited height scrolls long text inside the card. Inactive previews stay compact.",
        control: { type: "dropdown", key: "activeCardHeightMode", options: ACTIVE_CARD_HEIGHT_OPTIONS, defaultValue: DEFAULT_SETTINGS.activeCardHeightMode }
      },
      this.sliderDefinition("Horizontal spacing", "Space between columns in pixels.", "horizontalSpacing", 8, 48, 2),
      this.sliderDefinition("Vertical spacing", "Space between cards in pixels.", "verticalSpacing", 4, 32, 2),
      this.sliderDefinition("Minimum zoom", "Lowest scene zoom, between 25% and the maximum zoom.", "minZoomLevel", 25, this.plugin.settings.maxZoomLevel * 100, 5, "%"),
      this.sliderDefinition("Maximum zoom", "Highest scene zoom, between the minimum zoom and 500%.", "maxZoomLevel", this.plugin.settings.minZoomLevel * 100, 500, 5, "%"),
      this.sliderDefinition("Default zoom", "Default scene zoom level.", "zoomLevel", this.plugin.settings.minZoomLevel * 100, this.plugin.settings.maxZoomLevel * 100, 5, "%"),
      this.sliderDefinition("Preview snippet length", "Maximum characters to show in card preview.", "previewSnippetLength", 80, 600, 10),
      ...CARD_VISIBILITY_CONTROLS.map(([key, name, desc]) => this.sliderDefinition(name, desc, key, 0, 100, 5, "%")),
      this.toggleDefinition("Drag and drop", "Enable drag-and-drop reordering across columns.", "dragAndDrop"),
      this.toggleDefinition(...DROP_LABEL_SETTING, "showAllDropLabels"),
      this.toggleDefinition("Ctrl/Cmd + wheel zoom", "Zoom the branching scene with Ctrl/Cmd + mouse wheel.", "enableCtrlWheelZoom"),
      this.toggleDefinition("Auto-open managed notes", "Open managed notes directly in the branch view when you open them normally.", "autoOpenManagedNotes"),
      this.toggleDefinition("Show breadcrumb path", "Show the active block path as a breadcrumb strip.", "showBreadcrumb"),
      this.toggleDefinition("Show breadcrumb flow", "Show subtle connectors between breadcrumb items.", "showBreadcrumbFlow"),
      {
        name: "Preferred breadcrumb line prefix",
        desc: "Use the first non-empty line that starts with this prefix for breadcrumb labels. Leave blank to skip prefix matching.",
        control: {
          type: "text",
          key: "breadcrumbLabelPreferredPrefix",
          placeholder: "#",
          defaultValue: DEFAULT_SETTINGS.breadcrumbLabelPreferredPrefix
        }
      },
      {
        name: "Breadcrumb fallback",
        desc: "What to use when no preferred-prefix line exists.",
        control: {
          type: "dropdown",
          key: "breadcrumbLabelFallback",
          options: { firstLine: "First non-empty line", snippet: "Clean snippet", none: "No fallback" },
          defaultValue: DEFAULT_SETTINGS.breadcrumbLabelFallback
        }
      },
      this.toggleDefinition("Selected block panel", "Show the focused selected-block panel alongside the branching editor.", "liveLinearPreview")
    ];
    return definitions.filter((definition) =>
      !Platform.isMobile || !["splitDirection", "dragAndDrop", "showAllDropLabels", "liveLinearPreview"].includes(definition.control.key)
    );
  }

  getControlValue(key: string): unknown {
    if (key === "zoomLevel" || key === "minZoomLevel" || key === "maxZoomLevel") {
      return Math.round(this.plugin.settings[key] * 100);
    }
    return (this.plugin.settings as unknown as Record<string, unknown>)[key];
  }

  async setControlValue(key: string, value: unknown): Promise<void> {
    if (!(key in DEFAULT_SETTINGS)) {
      return;
    }

    if (key === "currentColumnVisibility" || key === "otherColumnsVisibility") {
      this.plugin.settings[key] = normalizeCardVisibility(value);
      this.plugin.getBranchViews().forEach(view => view.refreshCardVisibility());
      await this.plugin.saveSettings();
      return;
    }

    const settings = this.plugin.settings as unknown as Record<string, unknown>;
    if (key === "zoomLevel" || key === "minZoomLevel" || key === "maxZoomLevel") {
      const bounds = normalizeZoomBounds(this.plugin.settings.minZoomLevel, this.plugin.settings.maxZoomLevel);
      const next = typeof value === "number" ? value / 100 : NaN;
      if (key === "minZoomLevel") bounds.min = clampZoomLevel(next, { min: MIN_ZOOM_LEVEL, max: bounds.max });
      if (key === "maxZoomLevel") bounds.max = clampZoomLevel(next, { min: bounds.min, max: MAX_ZOOM_LEVEL });
      this.plugin.settings.minZoomLevel = bounds.min;
      this.plugin.settings.maxZoomLevel = bounds.max;
      this.plugin.settings.zoomLevel = clampZoomLevel(key === "zoomLevel" ? next : this.plugin.settings.zoomLevel, bounds);
      await this.plugin.saveSettings();
      this.plugin.refreshAllBranchViews();
      return;
    }
    settings[key] = key === "overviewOrientation" || key === "branchOrientation"
      ? normalizeOverviewOrientation(value) ?? "horizontal"
      : key === "activeCardHeightMode"
        ? normalizeActiveCardHeightMode(value)
      : key === "showAllDropLabels"
        ? value === true
      : key === "breadcrumbLabelPreferredPrefix" && typeof value === "string"
        ? value.trim()
        : value;
    await this.plugin.saveSettings();

    if (key === "activeCardHeightMode") {
      this.plugin.refreshAllBranchViews({ activeCardHeightChanged: true });
    } else if (key === "overviewOrientation") {
      this.plugin.refreshOverviewOrientations();
    } else if (key === "branchOrientation") {
      this.plugin.refreshBranchOrientations();
    } else if (key === "layoutDirection") {
      this.plugin.refreshAllBranchViews({ layoutDirectionChanged: true });
    } else if (["activeThemeId", "cardWidth", "cardMinHeight", "horizontalSpacing", "verticalSpacing", "zoomLevel", "previewSnippetLength", "dragAndDrop", "showBreadcrumb", "showBreadcrumbFlow", "breadcrumbLabelPreferredPrefix", "breadcrumbLabelFallback", "liveLinearPreview"].includes(key)) {
      this.plugin.refreshAllBranchViews();
    }
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    containerEl.addClass("arbor-settings");

    this.renderThemeSettings(containerEl);

    new Setting(containerEl)
      .setName("Layout direction")
      .setDesc("Choose which side the root starts on. Text and Markdown stay unchanged.")
      .addDropdown((dropdown) =>
        dropdown
          .addOption("ltr", "Left to right")
          .addOption("rtl", "Right to left")
          .setValue(this.plugin.settings.layoutDirection)
          .onChange(async (value) => {
            this.plugin.settings.layoutDirection = value as ArborSettings["layoutDirection"];
            await this.plugin.saveSettings();
            this.plugin.refreshAllBranchViews({ layoutDirectionChanged: true });
          })
      );

    for (const key of ["branchOrientation", "overviewOrientation"] as const) {
      new Setting(containerEl)
        .setName(key === "branchOrientation" ? "Branch editor layout" : "Tree overview layout")
        .setDesc("Choose the default layout. Individual notes can save their own layout.")
        .addDropdown((dropdown) => {
          Object.entries(ORIENTATION_OPTIONS).forEach(([value, label]) => { dropdown.addOption(value, label); });
          dropdown.setValue(this.plugin.settings[key])
            .onChange((value) => { void this.setControlValue(key, value); });
        });
    }

    new Setting(containerEl)
      .setName("Default opening mode")
      .setDesc("Choose whether notes open in the branch editor or tree overview.")
      .addDropdown((dropdown) =>
        dropdown
          .addOption("editor", "Branch editor")
          .addOption("overview", "Tree overview")
          .setValue(this.plugin.settings.defaultPresentationMode)
          .onChange(async (value) => {
            this.plugin.settings.defaultPresentationMode = value as ArborSettings["defaultPresentationMode"];
            await this.plugin.saveSettings();
          })
      );

    if (!Platform.isMobile) {
      new Setting(containerEl)
        .setName("Split direction")
        .setDesc("Choose where the branch view opens relative to the current note.")
        .addDropdown((dropdown) =>
          dropdown
            .addOption("vertical", "Vertical split")
            .addOption("horizontal", "Horizontal split")
            .setValue(this.plugin.settings.splitDirection)
            .onChange(async (value) => {
              this.plugin.settings.splitDirection = value as ArborSettings["splitDirection"];
              await this.plugin.saveSettings();
            })
        );
    }

    this.addNumericSetting(containerEl, "Card width", "Card width in pixels.", "cardWidth", 220, 520, 10);
    this.addNumericSetting(containerEl, "Card minimum height", "Minimum card height in pixels.", "cardMinHeight", 80, 300, 10);
    new Setting(containerEl)
      .setName("Active card height")
      .setDesc("Branch editor: fit content scrolls the whole card in its column. Limited height scrolls long text inside the card. Inactive previews stay compact.")
      .addDropdown(dropdown => {
        Object.entries(ACTIVE_CARD_HEIGHT_OPTIONS).forEach(([value, label]) => { dropdown.addOption(value, label); });
        dropdown.setValue(this.plugin.settings.activeCardHeightMode)
          .onChange(value => { void this.setControlValue("activeCardHeightMode", value); });
      });
    this.addNumericSetting(containerEl, "Horizontal spacing", "Space between columns in pixels.", "horizontalSpacing", 8, 48, 2);
    this.addNumericSetting(containerEl, "Vertical spacing", "Space between cards in pixels.", "verticalSpacing", 4, 32, 2);
    this.addNumericSetting(containerEl, "Minimum zoom", "Lowest scene zoom, between 25% and the maximum zoom.", "minZoomLevel", 25, this.plugin.settings.maxZoomLevel * 100, 5, "%");
    this.addNumericSetting(containerEl, "Maximum zoom", "Highest scene zoom, between the minimum zoom and 500%.", "maxZoomLevel", this.plugin.settings.minZoomLevel * 100, 500, 5, "%");
    this.addNumericSetting(containerEl, "Default zoom", "Default scene zoom level.", "zoomLevel", this.plugin.settings.minZoomLevel * 100, this.plugin.settings.maxZoomLevel * 100, 5, "%");
    this.addNumericSetting(containerEl, "Preview snippet length", "Maximum characters to show in card preview.", "previewSnippetLength", 80, 600, 10);
    for (const [key, name, desc] of CARD_VISIBILITY_CONTROLS) {
      this.addNumericSetting(containerEl, name, desc, key, 0, 100, 5, "%");
    }

    if (!Platform.isMobile) {
      new Setting(containerEl)
        .setName("Drag and drop")
        .setDesc("Enable drag-and-drop reordering across columns.")
        .addToggle((toggle) =>
          toggle.setValue(this.plugin.settings.dragAndDrop).onChange(async (value) => {
            this.plugin.settings.dragAndDrop = value;
            await this.plugin.saveSettings();
            this.plugin.refreshAllBranchViews();
          })
        );
      new Setting(containerEl)
        .setName(DROP_LABEL_SETTING[0])
        .setDesc(DROP_LABEL_SETTING[1])
        .addToggle(toggle => toggle.setValue(this.plugin.settings.showAllDropLabels)
          .onChange(value => this.setControlValue("showAllDropLabels", value)));
    }

    new Setting(containerEl)
      .setName("Ctrl/Cmd + wheel zoom")
      .setDesc("Zoom the branching scene with Ctrl/Cmd + mouse wheel.")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.enableCtrlWheelZoom).onChange(async (value) => {
          this.plugin.settings.enableCtrlWheelZoom = value;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("Auto-open managed notes")
      .setDesc("Open managed notes directly in the branch view when you open them normally.")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.autoOpenManagedNotes).onChange(async (value) => {
          this.plugin.settings.autoOpenManagedNotes = value;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("Show breadcrumb path")
      .setDesc("Show the active block path as a breadcrumb strip.")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.showBreadcrumb).onChange(async (value) => {
          this.plugin.settings.showBreadcrumb = value;
          await this.plugin.saveSettings();
          this.plugin.refreshAllBranchViews();
        })
      );

    new Setting(containerEl)
      .setName("Show breadcrumb flow")
      .setDesc("Show subtle connectors between breadcrumb items.")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.showBreadcrumbFlow).onChange(async (value) => {
          this.plugin.settings.showBreadcrumbFlow = value;
          await this.plugin.saveSettings();
          this.plugin.refreshAllBranchViews();
        })
      );

    new Setting(containerEl)
      .setName("Preferred breadcrumb line prefix")
      .setDesc("Use the first non-empty line that starts with this prefix for breadcrumb labels. Leave blank to skip prefix matching.")
      .addText((text) =>
        text
          .setPlaceholder("#")
          .setValue(this.plugin.settings.breadcrumbLabelPreferredPrefix)
          .onChange(async (value) => {
            this.plugin.settings.breadcrumbLabelPreferredPrefix = value.trim();
            await this.plugin.saveSettings();
            this.plugin.refreshAllBranchViews();
          })
      );

    new Setting(containerEl)
      .setName("Breadcrumb fallback")
      .setDesc("What to use when no preferred-prefix line exists.")
      .addDropdown((dropdown) =>
        dropdown
          .addOption("firstLine", "First non-empty line")
          .addOption("snippet", "Clean snippet")
          .addOption("none", "No fallback")
          .setValue(this.plugin.settings.breadcrumbLabelFallback)
          .onChange(async (value) => {
            this.plugin.settings.breadcrumbLabelFallback = value as ArborSettings["breadcrumbLabelFallback"];
            await this.plugin.saveSettings();
            this.plugin.refreshAllBranchViews();
          })
      );

    if (!Platform.isMobile) {
      new Setting(containerEl)
        .setName("Selected block panel")
        .setDesc("Show the focused selected-block panel alongside the branching editor.")
        .addToggle((toggle) =>
          toggle.setValue(this.plugin.settings.liveLinearPreview).onChange(async (value) => {
            this.plugin.settings.liveLinearPreview = value;
            await this.plugin.saveSettings();
            this.plugin.refreshAllBranchViews();
          })
        );
    }

  }

  private themeOptions(): Record<string, string> {
    const options: Record<string, string> = { [AUTOMATIC_THEME_ID]: "Automatic — Obsidian" };
    BUILT_IN_THEMES.forEach((theme) => {
      options[theme.id] = `Built-in · ${theme.name}`;
    });
    this.plugin.settings.customThemes.forEach((theme) => {
      options[theme.id] = `My themes · ${theme.name}`;
    });
    return options;
  }

  private renderThemeSettings(container: HTMLElement): void {
    new Setting(container)
      .setName("Theme")
      .setDesc("Follow Obsidian or choose a built-in or saved theme.")
      .addDropdown((dropdown) => {
        Object.entries(this.themeOptions()).forEach(([id, label]) => {
          dropdown.addOption(id, label);
        });
        dropdown
          .setValue(this.plugin.settings.activeThemeId)
          .onChange(async (value) => {
            this.plugin.settings.activeThemeId = value;
            await this.plugin.saveSettings();
            this.plugin.refreshAllBranchViews();
          });
      })
      .addButton((button) =>
        button
          .setButtonText("Theme studio…")
          .setCta()
          .onClick(() => this.plugin.openThemeStudio())
      );
  }

  private addNumericSetting(
    containerEl: HTMLElement,
    name: string,
    description: string,
    key: NumericSettingKey,
    min: number,
    max: number,
    step: number,
    _format: "px" | "%" | "raw" = "px"
  ): void {
    new Setting(containerEl)
      .setName(name)
      .setDesc(description)
      .addSlider((slider) =>
        slider
          .setLimits(min, max, step)
          .setDynamicTooltip()
          .setValue(this.getControlValue(key) as number)
          .onChange(async (value) => {
            await this.setControlValue(key, value);
            if (key === "minZoomLevel" || key === "maxZoomLevel") this.display();
          })
      );
  }

  private sliderDefinition(
    name: string,
    desc: string,
    key: NumericSettingKey,
    min: number,
    max: number,
    step: number,
    suffix = "px"
  ): ArborSettingDefinition {
    const defaultValue = key === "zoomLevel" || key === "minZoomLevel" || key === "maxZoomLevel"
      ? DEFAULT_SETTINGS[key] * 100 : DEFAULT_SETTINGS[key];
    return {
      name,
      desc,
      control: {
        type: "slider",
        key,
        min,
        max,
        step,
        defaultValue,
        displayFormat: suffix === "%" ? (value) => `${value}%` : undefined
      }
    };
  }

  private toggleDefinition(
    name: string,
    desc: string,
    key: Extract<keyof ArborSettings, "dragAndDrop" | "showAllDropLabels" | "enableCtrlWheelZoom" | "autoOpenManagedNotes" | "showBreadcrumb" | "showBreadcrumbFlow" | "liveLinearPreview">
  ): ArborSettingDefinition {
    return { name, desc, control: { type: "toggle", key, defaultValue: DEFAULT_SETTINGS[key] } };
  }
}
