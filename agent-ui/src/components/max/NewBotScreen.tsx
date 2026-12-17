import { useEffect, useState } from "react";
import { Check, ChevronLeft, ChevronRight, FileText, MoreHorizontal, Plus } from "lucide-react";
import { blobPath, type Shape } from "./BotMark";
import { BOT_ICONS, BotIcon, type BotIconId } from "./iconsroom";
import { BoopAvatar } from "./boopface";
import { BOT_LOOKS, lookById, type BotLook } from "./boopface/looks";
import { botClient, NoraApiError } from "../../lib/bots/botClient";
import type { ToolDescriptorDto } from "../../lib/bots/noraApi";
import "./new-bot.css";

const COLORS: { value: string; label: string }[] = [
  { value: "#0d0d0d", label: "مشکی" },
  { value: "#8a5a3b", label: "قهوه‌ای" },
  { value: "#ef4444", label: "قرمز" },
  { value: "#f97316", label: "نارنجی" },
  { value: "#f59e0b", label: "کهربایی" },
  { value: "#22c55e", label: "سبز" },
  { value: "#2dd4bf", label: "فیروزه‌ای" },
  { value: "#3b82f6", label: "آبی" },
  { value: "#8b5cf6", label: "بنفش" },
  { value: "#ec4899", label: "صورتی" },
  { value: "#6b7280", label: "خاکستری" },
];

type ShapeId = "circle" | "ellipse" | "squircle" | "pill" | "triangle" | "hexagon" | "cloud" | "drop";

const BOT_SHAPES: Record<ShapeId, Shape> = {
  circle: { kind: "blob", radii: [46, 46, 46, 46, 46, 46, 46, 46], rotate: 0 },
  ellipse: { kind: "blob", radii: [48, 34, 48, 34, 48, 34, 48, 34], rotate: 0 },
  squircle: { kind: "squircle", rotate: 0 },
  pill: { kind: "blob", radii: [48, 26, 48, 26, 48, 26, 48, 26], rotate: 0 },
  triangle: { kind: "blob", radii: [46, 46, 46], rotate: 0 },
  hexagon: { kind: "blob", radii: [45, 45, 45, 45, 45, 45], rotate: 0 },
  cloud: { kind: "flower", lobes: 8, outer: 48, inner: 38 },
  drop: { kind: "blob", radii: [40, 34, 46, 48, 48, 48, 46, 34], rotate: 0 },
};

const SHAPES: { id: ShapeId; label: string }[] = [
  { id: "circle", label: "دایره" },
  { id: "ellipse", label: "بیضی" },
  { id: "squircle", label: "مربع گرد" },
  { id: "pill", label: "قرص" },
  { id: "triangle", label: "مثلث" },
  { id: "hexagon", label: "شش‌ضلعی" },
  { id: "cloud", label: "ابر" },
  { id: "drop", label: "قطره" },
];

const DEFAULT_COLOR = COLORS[0].value;
const DEFAULT_SHAPE: ShapeId = "circle";
const DEFAULT_EYES = { x: 34, y: 34, rot: 28, gap: 12, long: 21 };

function ShapeGlyph({ shape, color }: { shape: ShapeId; color: string }) {
  switch (shape) {
    case "ellipse":
      return <ellipse cx="50" cy="50" rx="48" ry="37" fill={color} />;
    case "squircle":
      return <rect x="5" y="5" width="90" height="90" rx="30" fill={color} />;
    case "pill":
      return <rect x="2" y="27" width="96" height="46" rx="23" fill={color} />;
    case "triangle":
      return <path d="M50,9 L92,87 L8,87 Z" fill={color} stroke={color} strokeWidth="12" strokeLinejoin="round" />;
    case "hexagon":
      return <path d="M50,6 L88,28 L88,72 L50,94 L12,72 L12,28 Z" fill={color} stroke={color} strokeWidth="8" strokeLinejoin="round" />;
    case "cloud":
      return <path d={blobPath([48, 38, 48, 38, 48, 38, 48, 38, 48, 38, 48, 38])} fill={color} />;
    case "drop":
      return <path d="M50,6 C74,34 91,49 91,64 A41,41 0 0,1 9,64 C9,49 26,34 50,6 Z" fill={color} />;
    default:
      return <circle cx="50" cy="50" r="46" fill={color} />;
  }
}

/** The eye slashes sit lower on the pointy shapes, so the preview stays centred. */
const EYES_AT: Record<ShapeId, number> = {
  circle: 0,
  ellipse: 2,
  squircle: 0,
  pill: 0,
  triangle: 14,
  hexagon: 4,
  cloud: 2,
  drop: 10,
};

function PreviewMark({
  shape,
  color,
  icon,
  look,
}: {
  shape: ShapeId;
  color: string;
  icon: BotIconId | null;
  look: BotLook | undefined;
}) {
  if (look) return <BoopAvatar skin={look.skin} color={look.color ?? color} size={128} />;
  if (icon) return <BotIcon id={icon} size={112} color={color} />;
  const shift = EYES_AT[shape];
  return (
    <svg viewBox="0 0 100 100" width={104} height={104} aria-hidden="true">
      <ShapeGlyph shape={shape} color={color} />
      <g transform={`rotate(-16 50 ${44 + shift}) translate(0 ${shift})`}>
        <rect x="40" y="30" width="10" height="22" rx="5" fill="#fff" opacity={0.96} />
        <rect x="53" y="35" width="10" height="26" rx="5" fill="#fff" opacity={0.96} />
      </g>
    </svg>
  );
}

export function NewBotScreen({
  onBack,
  dark,
  onToggleTheme,
  onCreated,
}: {
  onBack: () => void;
  dark: boolean;
  onToggleTheme: () => void;
  onCreated?: (botId: string) => void;
}) {
  const [name, setName] = useState("");
  const [title, setTitle] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [color, setColor] = useState(DEFAULT_COLOR);
  const [shape, setShape] = useState<ShapeId>(DEFAULT_SHAPE);
  const [icon, setIcon] = useState<BotIconId | null>(null);
  const [lookId, setLookId] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const look = lookById(lookId);
  const [toolIds, setToolIds] = useState<ReadonlySet<string>>(new Set());
  const [tools, setTools] = useState<readonly ToolDescriptorDto[]>([]);
  const [toolsState, setToolsState] = useState<"loading" | "ready" | "unavailable">("loading");
  const [toolError, setToolError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    botClient()
      .listTools()
      .then((list) => {
        if (cancelled) return;
        setTools(list);
        setToolsState(list.length > 0 ? "ready" : "unavailable");
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setToolsState("unavailable");
        setToolError(error instanceof Error ? error.message : "فهرست ابزارهای Backend در دسترس نیست");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const reset = () => {
    setColor(DEFAULT_COLOR);
    setShape(DEFAULT_SHAPE);
    setIcon(null);
    setLookId(null);
  };

  const save = async () => {
    if (name.trim().length === 0 || saving) return;
    setSaving(true);
    setSaveError(null);
    try {
      const created = await botClient().createBot({
        displayName: name.trim(),
        ...(title.trim().length > 0 && { description: title.trim() }),
        // New bots start deny-all on the backend; only the tools the user
        // explicitly allowed here are granted.
        configuration: {
          ...(toolIds.size > 0 && {
            toolPermissions: [...toolIds].map((toolId) => ({ toolId, allowed: true })),
          }),
        },
        metadata: {
          color,
          shape: JSON.stringify(BOT_SHAPES[shape]),
          eyes: JSON.stringify(DEFAULT_EYES),
          ...(lookId !== null && { lookId }),
          ...(icon !== null && { icon }),
        },
      });
      onCreated?.(created.bot.id);
      onBack();
    } catch (error) {
      const isAuthError = error instanceof NoraApiError && (error.status === 401 || error.status === 403);
      const detail = error instanceof Error ? error.message.trim() : "";
      setSaveError(
        isAuthError
          ? detail.length > 0
            ? `احراز هویت Backend Nora ناموفق بود — ${detail}`
            : "احراز هویت Backend Nora ناموفق بود"
          : detail.length > 0
            ? `ذخیره نشد — ${detail}`
            : "ذخیره نشد — دوباره تلاش کن",
      );
      setSaving(false);
    }
  };

  return (
    <div className="newbot" dir="ltr">
      <div className="newbot__col">
        <div className="newbot__top">
          <button type="button" className="newbot__round" onClick={onBack} aria-label="بازگشت به فهرست دستیارها">
            <ChevronLeft size={24} strokeWidth={2.2} />
          </button>
          <div className="newbot__more">
            <button
              type="button"
              className="newbot__round"
              onClick={() => setMenuOpen((open) => !open)}
              aria-label="گزینه‌های بیشتر"
              aria-expanded={menuOpen}
            >
              <MoreHorizontal size={22} strokeWidth={2.6} />
            </button>
            {menuOpen && (
              <div className="newbot__menu" role="menu">
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={!dark}
                  onClick={() => {
                    if (dark) onToggleTheme();
                    setMenuOpen(false);
                  }}
                >
                  حالت روشن
                </button>
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={dark}
                  onClick={() => {
                    if (!dark) onToggleTheme();
                    setMenuOpen(false);
                  }}
                >
                  حالت تیره
                </button>
              </div>
            )}
          </div>
        </div>

        <div className="newbot__mark">
          <PreviewMark shape={shape} color={color} icon={icon} look={look} />
        </div>

        <div className="newbot__card newbot__identity">
          <input
            className="newbot__name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            aria-label="نام دستیار"
            placeholder="New bot"
          />
          <div className="newbot__rule" />
          <input
            className="newbot__title"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            aria-label="عنوان (اختیاری)"
            placeholder="Title (optional)"
          />
        </div>
        {saveError !== null && (
          <p className="newbot__error" role="alert">
            {saveError}
          </p>
        )}

        <p className="newbot__label">Character</p>

        <div className="newbot__card newbot__character">
          <div className="newbot__colors">
            {COLORS.map((entry) => (
              <button
                key={entry.value}
                type="button"
                className={`newbot__swatch${color === entry.value ? " newbot__swatch--on" : ""}`}
                style={{ background: entry.value }}
                onClick={() => setColor(entry.value)}
                aria-label={`رنگ ${entry.label}`}
                aria-pressed={color === entry.value}
              />
            ))}
          </div>

          <div className="newbot__rule" />

          <p className="newbot__iconslabel">Bot avatar</p>
          <div className="newbot__avatars">
            {BOT_LOOKS.map((entry) => {
              const on = lookId === entry.id;
              return (
                <button
                  key={entry.id}
                  type="button"
                  className={`newbot__avatar${on ? " newbot__avatar--on" : ""}`}
                  onClick={() => setLookId(on ? null : entry.id)}
                  aria-label={`آواتار ${entry.label}`}
                  aria-pressed={on}
                  title={entry.label}
                >
                  <BoopAvatar skin={entry.skin} color={entry.color ?? color} size={30} calm />
                </button>
              );
            })}
          </div>

          <div className="newbot__rule" />

          <p className="newbot__iconslabel">3D icon</p>
          <div className="newbot__icons">
            {BOT_ICONS.map((entry) => (
              <button
                key={entry.id}
                type="button"
                className={`newbot__icon${icon === entry.id ? " newbot__icon--on" : ""}`}
                onClick={() => setIcon(icon === entry.id ? null : entry.id)}
                aria-label={`آیکون ${entry.label}`}
                aria-pressed={icon === entry.id}
              >
                <BotIcon id={entry.id} size={26} color={color} />
              </button>
            ))}
          </div>

          <div className="newbot__rule" />

          <div className="newbot__shapes">
            {SHAPES.map((entry) => (
              <button
                key={entry.id}
                type="button"
                className={`newbot__shape${shape === entry.id ? " newbot__shape--on" : ""}`}
                onClick={() => setShape(entry.id)}
                aria-label={`شکل ${entry.label}`}
                aria-pressed={shape === entry.id}
              >
                <svg viewBox="0 0 100 100" width={26} height={26} aria-hidden="true">
                  <ShapeGlyph shape={entry.id} color="currentColor" />
                </svg>
              </button>
            ))}
          </div>

          <div className="newbot__rule" />

          <button type="button" className="newbot__reset" onClick={reset}>
            Reset to default
          </button>
        </div>

        <p className="newbot__hint">How this agent's mark looks everywhere</p>

        <button type="button" className="newbot__card newbot__row">
          <FileText size={20} strokeWidth={1.9} />
          <span>Instructions</span>
          <ChevronRight size={20} strokeWidth={2} className="newbot__chev" />
        </button>

        <p className="newbot__label">Tools</p>

        <div className="newbot__card newbot__tools" data-testid="newbot-tools">
          {toolsState === "loading" && <p className="newbot__empty">در حال دریافت ابزارهای Backend…</p>}
          {toolsState === "unavailable" && (
            <p className="newbot__empty" role="alert">
              {toolError ?? "ابزارهای Backend Nora در دسترس نیستند؛ ربات بدون مجوز ابزار ساخته می‌شود."}
            </p>
          )}
          {toolsState === "ready" &&
            tools.map((tool) => {
              const on = toolIds.has(tool.toolId);
              return (
                <label key={tool.toolId} className="newbot__tool">
                  <input
                    type="checkbox"
                    checked={on}
                    onChange={() => {
                      setToolIds((current) => {
                        const next = new Set(current);
                        if (next.has(tool.toolId)) next.delete(tool.toolId);
                        else next.add(tool.toolId);
                        return next;
                      });
                    }}
                  />
                  <span className="newbot__tool-name">{tool.toolId}</span>
                  {tool.requiresApproval === true && <span className="newbot__tool-approval">approval</span>}
                </label>
              );
            })}
        </div>

        <p className="newbot__label">Routines</p>

        <div className="newbot__card newbot__routines">
          <p className="newbot__empty">No routines yet</p>
          <div className="newbot__rule" />
          <button type="button" className="newbot__add">
            <Plus size={19} strokeWidth={2.4} />
            <span>Add routine</span>
          </button>
        </div>

        <div className="newbot__fabwrap">
          <button
            type="button"
            className="newbot__fab"
            aria-label="ساخت دستیار"
            onClick={save}
            disabled={saving || name.trim().length === 0}
          >
            <Check size={24} strokeWidth={2.2} />
          </button>
        </div>
      </div>
    </div>
  );
}
