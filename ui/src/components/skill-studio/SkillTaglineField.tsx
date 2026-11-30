import { COMPANY_SKILL_TAGLINE_MAX_LENGTH } from "@tickernelz/wardmote-shared";
import { Input } from "@/components/ui/input";
import { clampSkillTagline } from "@/lib/skill-create";

export function SkillTaglineField({
  id,
  value,
  onChange,
  invalid = false,
  placeholder,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  invalid?: boolean;
  placeholder?: string;
}) {
  const hintId = `${id}-hint`;
  return (
    <div className="space-y-1">
      <Input
        id={id}
        value={value}
        maxLength={COMPANY_SKILL_TAGLINE_MAX_LENGTH}
        onChange={(event) => onChange(clampSkillTagline(event.target.value))}
        placeholder={placeholder}
        aria-invalid={invalid}
        aria-describedby={hintId}
      />
      <p id={hintId} className="flex items-baseline justify-between gap-3 text-xs text-ink-3">
        <span>One line for the skill card. Full instructions go in the skill content.</span>
        <span className="shrink-0 tabular-nums">
          {value.length}/{COMPANY_SKILL_TAGLINE_MAX_LENGTH}
        </span>
      </p>
    </div>
  );
}
