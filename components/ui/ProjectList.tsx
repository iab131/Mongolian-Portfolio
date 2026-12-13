import Image from "next/image";
import Link from "next/link";
import { gers } from "@/content/gers";
import { projectsInGer } from "@/content/projects";

/**
 * Every project, grouped by ger. The no-3D way in.
 * With `onSelect` (inside the world) items open the panel; without it they link to /projects/[slug].
 */
export function ProjectList({ onSelect }: { onSelect?: (slug: string) => void }) {
  return (
    <div className="project-list">
      {gers.map((g, gi) => (
        <section key={g.id} className="list-ger" style={{ "--accent": g.accent } as React.CSSProperties}>
          <header className="list-ger-head">
            <span className="list-ger-index" aria-hidden>
              {String(gi + 1).padStart(2, "0")}
            </span>
            <h2>{g.name}</h2>
            <p>{g.blurb}</p>
          </header>
          <ul>
            {projectsInGer(g.id).map((p) => {
              const inner = (
                <>
                  {p.image && (
                    <span className="card-thumb">
                      <Image src={p.image} alt="" width={320} height={200} sizes="(max-width: 640px) 100vw, 320px" />
                      {p.featured && <span className="badge card-badge">Featured</span>}
                    </span>
                  )}
                  <span className="card-body">
                    {!p.image && p.featured && <span className="badge">Featured</span>}
                    <strong>{p.title}</strong>
                    <span>{p.pitch}</span>
                  </span>
                </>
              );
              return (
                <li key={p.slug}>
                  {onSelect ? (
                    <button type="button" className="card" onClick={() => onSelect(p.slug)}>
                      {inner}
                    </button>
                  ) : (
                    <Link className="card" href={`/projects/${p.slug}`}>
                      {inner}
                    </Link>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}
