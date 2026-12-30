interface RoleAvatarProps {
  src?: string | null;
  name: string;
  sizeClassName: string;
}

// Keep the same monogram in the library, the editor and trial messages.
const tones = [
  "bg-primary/10 text-primary",
  "bg-info-soft text-info-text",
  "bg-success-soft text-success-text",
  "bg-warning-soft text-warning-text",
];

export default function RoleAvatar({
  src,
  name,
  sizeClassName,
}: RoleAvatarProps) {
  if (!src) {
    const letters = Array.from(name.trim());
    const tone = tones[letters.reduce((sum, char) => sum + char.codePointAt(0)!, 0) % tones.length];
    return (
      <div aria-hidden="true"
        className={`flex items-center justify-center rounded-full font-serif font-semibold ${tone} ${sizeClassName}`}
      >
        {letters[0]}
      </div>
    );
  }

  return (
    <img
      src={src}
      alt=""
      className={`rounded-full border border-border bg-surface-secondary object-cover ${sizeClassName}`}
      draggable={false}
    />
  );
}
