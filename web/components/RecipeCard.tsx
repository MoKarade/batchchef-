// Carte recette — format compact lisible d'un coup d'œil sur téléphone.
import Link from "next/link";
import { Durees } from "@/components/Durees";
import { ImageRecette } from "@/components/ImageRecette";
import { LIBELLES, type TypePlat } from "@/lib/typePlat";

export function RecipeCard({
  href,
  title,
  imageUrl,
  prepMinutes,
  cuissonMinutes,
  type,
}: {
  href: string;
  title: string;
  imageUrl: string | null;
  prepMinutes?: number | null;
  cuissonMinutes?: number | null;
  type?: TypePlat | null;
  difficulte?: number | null;
}) {
  const hasDuree = Boolean(prepMinutes || cuissonMinutes);
  const hasMeta = Boolean(type) || hasDuree;
  return (
    <Link href={href} className="carte flex h-full items-center gap-3 p-3">
      {imageUrl && (
        <ImageRecette
          src={imageUrl}
          className="h-14 w-14 shrink-0 rounded-xl object-cover"
          lazy
        />
      )}
      <div className="min-w-0 flex-1">
        <h3 className="line-clamp-2 text-[0.9375rem] font-semibold leading-snug">{title}</h3>
        {hasMeta && (
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs doux">
            {type && <span>{LIBELLES[type]}</span>}
            {type && hasDuree ? <span aria-hidden="true">·</span> : null}
            <Durees prep={prepMinutes ?? null} cuisson={cuissonMinutes ?? null} compact />
          </div>
        )}
      </div>
    </Link>
  );
}
