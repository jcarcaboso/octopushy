import {
  Archive,
  Ban,
  Circle,
  CircleCheck,
  CircleMinus,
  CirclePause,
  CircleQuestionMark,
  CircleX,
  Clock,
  Hand,
  LoaderCircle,
  Minus,
  TriangleAlert,
  Unplug,
  type LucideIcon,
} from "lucide-react";
import { statusStyle, type StateIcon } from "./status";

const stateIcons: Record<StateIcon, LucideIcon> = {
  "circle-check": CircleCheck,
  "loader-circle": LoaderCircle,
  hand: Hand,
  clock: Clock,
  circle: Circle,
  ban: Ban,
  "circle-question-mark": CircleQuestionMark,
  "triangle-alert": TriangleAlert,
  "circle-x": CircleX,
  unplug: Unplug,
  "circle-minus": CircleMinus,
  minus: Minus,
  archive: Archive,
  "circle-pause": CirclePause,
};

interface Props {
  /** A status from components/status.ts; an unknown one shows as its own words in the idle tone. */
  status: string;
  /** plain: icon and word in the tone. solid: a filled chip, ink on the tone. quiet: a grey word beside the toned icon. */
  variant?: "plain" | "solid" | "quiet";
  /** Another word than the state's own, such as "Fits, 1 core over". */
  label?: string;
  /** The icon alone, with the word as its tooltip and for screen readers. */
  iconOnly?: boolean;
}

/** A state as Deck shows it: its icon and its word in the state's tone, never colour alone. */
export function StateMark({ status, variant = "plain", label, iconOnly = false }: Props) {
  const style = statusStyle(status);
  const Icon = stateIcons[style.mark];
  const word = label ?? style.word;
  const className = `st${variant === "plain" ? "" : ` st--${variant}`}`;
  const icon = (
    <Icon size={variant === "solid" ? 16 : 17} strokeWidth={2} className={style.mark === "loader-circle" ? "spin" : undefined} aria-hidden="true" />
  );
  if (iconOnly) {
    return (
      <span className={className} data-tone={style.state} data-status={status} title={word}>
        {icon}
        <span className="visually-hidden">{word}</span>
      </span>
    );
  }
  return (
    <span className={className} data-tone={style.state} data-status={status}>
      {icon}
      <span>{word}</span>
    </span>
  );
}
