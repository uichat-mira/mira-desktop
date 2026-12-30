interface RoleAvatarProps {
  src?: string | null;
  name: string;
  sizeClassName: string;
}

export default function RoleAvatar({
  src,
  name,
  sizeClassName,
}: RoleAvatarProps) {
  if (!src) {
    return (
      <div aria-hidden="true"
        className={`flex items-center justify-center rounded-full bg-primary/10 font-serif font-semibold text-primary ${sizeClassName}`}
      >
        {Array.from(name.trim())[0]}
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
