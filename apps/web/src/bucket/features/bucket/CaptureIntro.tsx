import { Palette } from "lucide-react";
import SkinMascot from "../../SkinMascot";
import {
  ICE_VOICES,
  type IceVoice,
  type Skin,
  type SkinCollection,
} from "../../skins";

export default function CaptureIntro({
  activeSkin,
  skinCollection,
  changeSkins,
  drag,
  submitting,
  workingId,
  suspended,
  feedSignal,
  visibleCount,
  onOpenSkinMarket,
  notify,
}: {
  activeSkin: Skin;
  skinCollection: SkinCollection;
  changeSkins: (next: SkinCollection) => void;
  drag: boolean;
  submitting: boolean;
  workingId: string;
  suspended: boolean;
  feedSignal: number;
  visibleCount: number;
  onOpenSkinMarket: () => void;
  notify: (message: string) => void;
}) {
  return (
    <section className="bucket-intro">
      <h1>
        什么都行，
        <br />
        <span className="hero-highlight">喂给它。</span>
      </h1>
      <div
        className={`skin-home-character ${activeSkin.art === "ice" ? "with-voices" : "is-default"}`}
      >
        <SkinMascot
          key={activeSkin.id}
          skin={activeSkin}
          iceVoice={skinCollection.iceVoice}
          state={drag ? "drag" : submitting || workingId ? "feeding" : "idle"}
          suspended={suspended}
          feedSignal={feedSignal}
        />
        {activeSkin.art === "ice" && (
          <fieldset className="ice-home-voices" aria-label="冰冰冰的声音">
            {Object.entries(ICE_VOICES).map(([id, label]) => (
              <button
                type="button"
                key={id}
                aria-label={label}
                aria-pressed={(skinCollection.iceVoice || "voice-1") === id}
                onClick={() => {
                  try {
                    changeSkins({
                      ...skinCollection,
                      iceVoice: id as IceVoice,
                    });
                  } catch (e) {
                    notify(e instanceof Error ? e.message : "声音保存失败");
                  }
                }}
              >
                {label}
              </button>
            ))}
          </fieldset>
        )}
      </div>
      <button
        className={`skin-home-change ${activeSkin.art === "bunny" ? "with-bunny" : ""}`}
        onClick={onOpenSkinMarket}
      >
        <Palette size={12} />
        {activeSkin.name} · 换个伙伴
      </button>
      <p className="count-line">
        它已经吃掉了 <b>{visibleCount}</b> 件
      </p>
    </section>
  );
}
