const { makeId } = require("../lib/sync-client");
const { localSkinAsset, prepareSkinImage } = require("../lib/skin-images");
const {
  NATIVE_SKIN_MOTIONS,
  SKIN_INTERACTION,
  BUILTIN_SKINS,
  ICE_VOICES,
  skinSound,
  BUNNY_CLIP,
  bunnyFrame,
  SKIN_MOTIONS,
  parseSkinCollection,
  MAX_CUSTOM_SKINS,
} = require("../lib/generated/desktop");
const { SKINS } = require("./shared");

function createSkinController({ wx, Date, setTimeout, clearTimeout }) {
  return {
    _disposeSkin() {
      this._skinImageRequest = null;
      this._stopSkinInteraction();
      const audio = this._skinAudio;
      this._skinAudio = null;
      this._skinAudioFile = "";
      if (audio) {
        try {
          audio.destroy?.();
        } catch (_) {}
      }
    },
    _loadSkins() {
      const collection = this._skinCollection || {
        selected: "whale",
        custom: [],
      };
      const skins = [...BUILTIN_SKINS, ...collection.custom].map((s) => ({
        ...s,
        image:
          s.art === "custom"
            ? this._skinPath(s)
            : ["capybara", "owl"].includes(s.art) ? this._builtinSkinArt(s.art)
            : s.art === "whale"
              ? "/assets/mascot.png"
              : s.art === "bunny"
                ? "/assets/bunny.png"
                : "/assets/ice.png",
      }));
      const activeSkin =
        skins.find((s) => s.id === collection.selected) || skins[0];
      this.setData({
        skins,
        iceVoices: Object.entries(ICE_VOICES).map(([id, label]) => ({
          id,
          label,
        })),
        iceVoice: collection.iceVoice || "voice-1",
        activeSkin,
        previewSkin: activeSkin,
        ...(this.data.activeSkin.id !== activeSkin.id
          ? { foxHomeReady: false, foxPreviewReady: false }
          : {}),
        skinMessage: activeSkin.hello,
      });
    },
    _skinPath(skin) {
      if (!wx.env || !wx.getFileSystemManager) return skin.image;
      const match = /^data:image\/(png|jpeg|webp);base64,(.+)$/.exec(skin.image);
      if (!match) return "/assets/mascot.png";
      const file = `${wx.env.USER_DATA_PATH}/shixu-${skin.id}.${match[1]}`;
      // Local files keep eight custom images from overflowing WeChat's setData limit.
      this._skinImageWrites ||= new Map();
      if (this._skinImageWrites.get(file) === skin.image) return file;
      try {
        wx.getFileSystemManager().writeFileSync(file, match[2], "base64");
        this._skinImageWrites.set(file, skin.image);
        return file;
      } catch {
        return "/assets/mascot.png";
      }
    },
    _builtinSkinArt(art) {
      try {
        return localSkinAsset(wx, `/assets/${art}.bin`, `${art}.webp`);
      } catch {
        return "/assets/mascot.png";
      }
    },
    openSkins() {
      this._stopSkinInteraction();
      this.setData({
        error: "", notice: "",
        skinOpen: true,
        foxPreviewReady: false,
        previewSkin: this.data.activeSkin,
        skinMessage: this.data.activeSkin.hello,
        skinEditor: false,
        skinImageBusy: false,
      });
    },
    closeSkins() {
      this._stopSkinInteraction();
      this._skinImageRequest = null;
      this.setData({
        skinOpen: false,
        skinEditor: false,
        skinImageBusy: false,
        skinMessage: this.data.activeSkin.hello,
        skinAnimating: false,
      });
    },
    previewSkin(event) {
      this._stopSkinInteraction();
      const s = this.data.skins.find(
        (s) => s.id === event.currentTarget.dataset.id,
      );
      if (!s) return;
      try {
        if (this.data.activeSkin.id === s.id) return this._acknowledge("当前正在使用这款皮肤");
        this._saveSkins({ ...this._skinCollection, selected: s.id });
        this._acknowledge("已换用" + s.name);
      } catch (error) {
        this._error(error);
      }
    },
    interactSkin() {
      const s = this.data.skinOpen ? this.data.previewSkin : this.data.activeSkin;
      this._stopSkinInteraction();
      this.setData({
        skinMessage: s.greeting,
        skinAnimating: s.art !== "ice",
      });
      if (s.art !== "bunny") this._startSkinMotion(s);
      if (skinSound(s, this.data.iceVoice) && this._prepareSkinAudio(s)) {
        try {
          this._skinSoundActive = true;
          this._skinAudio.play();
          if (s.art === "bunny" && !this._skinAudio.onPlay)
            this._startBunnyClip();
        } catch (_) {
          this._skinPlaybackFailed(this._skinAudio);
        }
      } else
        this._skinTimer = setTimeout(
          () => this._finishSkinInteraction(),
          SKIN_INTERACTION.greetingMs,
        );
    },
    foxResourceReady(event) {
      const preview = event.currentTarget.dataset.preview;
      if ((preview ? this.data.previewSkin : this.data.activeSkin).id !== "bunny") return;
      this.setData({
        [preview ? "foxPreviewReady" : "foxHomeReady"]: true,
      });
    },
    foxResourceError(event) {
      this.setData({
        [event.currentTarget.dataset.preview ? "foxPreviewReady" : "foxHomeReady"]: false,
      });
    },
    _startBunnyClip() {
      clearTimeout(this._bunnyTimer);
      const generation = (this._bunnyGeneration || 0) + 1;
      this._bunnyGeneration = generation;
      const started = Date.now();
      let lastPosition;
      const advance = () => {
        if (generation !== this._bunnyGeneration || !this.data.skinAnimating)
          return;
        const time = (Date.now() - started) / 1000;
        if (time >= BUNNY_CLIP.duration) {
          this._stopSkinInteraction();
          return;
        }
        const frame = bunnyFrame(time);
        const position = `transform:translate3d(${-frame.x * (BUNNY_CLIP.columns - 1) / BUNNY_CLIP.columns}%,${-frame.y * (BUNNY_CLIP.rows - 1) / BUNNY_CLIP.rows}%,0)`;
        if (position !== lastPosition) {
          this.setData({ bunnyPosition: position, ...(lastPosition ? {} : { bunnyPlaying: true }) });
          lastPosition = position;
        }
        const frameMs = 1000 / BUNNY_CLIP.fps;
        this._bunnyTimer = setTimeout(advance, Math.max(1, frameMs - ((Date.now() - started) % frameMs)));
      };
      advance();
    },
    _startSkinMotion(skin) {
      if (skin.art === "ice" || skin.art === "bunny") return;
      if (!wx.createAnimation) return;
      const motion = NATIVE_SKIN_MOTIONS[skin.motion];
      if (!motion) return;
      clearTimeout(this._skinMotionTimer);
      const generation = (this._skinMotionGeneration || 0) + 1;
      this._skinMotionGeneration = generation;
      this.setData({ skinNativeMotion: true });
      let index = 1,
        turns = 0;
      const advance = () => {
        if (!this.data.skinAnimating || generation !== this._skinMotionGeneration)
          return;
        const frame = motion.frames[index];
        const duration =
          ((frame.at - motion.frames[index - 1].at) * motion.duration) / 100;
        // Send one changed target per render. Re-exporting identical whole cycles
        // can be deduplicated by the native view after the first cycle.
        const animation = wx.createAnimation({
          duration,
          transformOrigin: "50% 83%",
          timingFunction: "ease-in-out",
        });
        for (const [method, ...args] of frame.commands) {
          if (skin.motion === "spin" && method === "rotate")
            animation.rotate(args[0] + 360 * turns);
          else animation[method](...args);
        }
        animation.step({ duration });
        this.setData({ skinAnimation: animation.export() });
        index++;
        if (index === motion.frames.length) {
          index = 1;
          turns++;
        }
        this._skinMotionTimer = setTimeout(advance, duration + 16);
      };
      advance();
    },
    _finishSkinInteraction() {
      clearTimeout(this._bunnyTimer);
      this._bunnyGeneration = (this._bunnyGeneration || 0) + 1;
      const skin = this.data.skinOpen
        ? this.data.previewSkin
        : this.data.activeSkin;
      clearTimeout(this._skinMotionTimer);
      this._skinMotionGeneration = (this._skinMotionGeneration || 0) + 1;
      const reset = this.data.skinNativeMotion && wx.createAnimation?.({ duration: 100 });
      if (reset) reset.translateY(0).scale(1, 1).rotate(0).step();
      this.setData({
        skinAnimating: false,
        skinNativeMotion: false,
        bunnyPlaying: false,
        bunnyPosition: "",
        skinMessage: skin.hello,
        ...(reset ? { skinAnimation: reset.export() } : {}),
      });
    },
    _stopSkinInteraction() {
      clearTimeout(this._skinTimer);
      this._skinSoundActive = false;
      const audio = this._skinAudio;
      if (audio) {
        try {
          audio.stop();
        } catch (_) {
          if (this._skinAudio === audio) {
            this._skinAudio = null;
            this._skinAudioFile = "";
          }
          try {
            audio.destroy?.();
          } catch (_) {}
        }
      }
      this._finishSkinInteraction();
    },
    _skinPlaybackFailed(audio) {
      if (this._skinAudio !== audio || !this._skinSoundActive) return;
      this._skinSoundActive = false;
      this._skinAudio = null;
      this._skinAudioFile = "";
      try { audio.destroy?.(); } catch {}
      this._finishSkinInteraction();
      if (this.data.skinOpen || this.data.tab === "capture")
        wx.showToast?.({ title: "声音暂时播不出", icon: "none" });
    },
    changeIceVoice(event) {
      const voice = event.currentTarget.dataset.voice;
      if (!Object.prototype.hasOwnProperty.call(ICE_VOICES, voice)) return;
      this._stopSkinInteraction();
      try {
        this._saveSkins({ ...this._skinCollection, iceVoice: voice });
      } catch (error) {
        this._error(error);
      }
    },
    _prepareSkinAudio(skin = this.data.activeSkin) {
      const file = skinSound(skin, this.data.iceVoice);
      if (!file) return false;
      if (this._skinAudio && this._skinAudioFile === file) return true;
      if (!wx.createInnerAudioContext) return false;
      let audio;
      try {
        const source = localSkinAsset(wx, "/assets/" + file, file);
        this._skinAudio?.destroy();
        this._skinAudio = null;
        audio = wx.createInnerAudioContext();
        const isCurrent = () => this._skinAudio === audio && this._skinSoundActive;
        audio.onEnded(() => {
          if (!isCurrent()) return;
          this._skinSoundActive = false;
          this._finishSkinInteraction();
        });
        if (audio.onPlay)
          audio.onPlay(() => {
            if (!isCurrent()) return;
            const s = this.data.skinOpen
              ? this.data.previewSkin
              : this.data.activeSkin;
            if (s.art === "bunny" && this.data.skinAnimating)
              this._startBunnyClip();
          });
        audio.onError(() => this._skinPlaybackFailed(audio));
        audio.obeyMuteSwitch = false;
        audio.volume = SKIN_INTERACTION.volume;
        audio.loop = false;
        audio.src = source;
        this._skinAudio = audio;
        this._skinAudioFile = file;
        return true;
      } catch (_) {
        try {
          if (audio) audio.destroy();
        } catch (_) {}
        return false;
      }
    },
    feedSkin() {
      this._stopSkinInteraction();
      const s = this.data.skinOpen ? this.data.previewSkin : this.data.activeSkin;
      this.setData({
        skinMessage: s.feeding,
        skinAnimating: s.art !== "ice",
      });
      this._startSkinMotion(s);
      this._skinTimer = setTimeout(
        () => this._finishSkinInteraction(),
        SKIN_INTERACTION.feedingMs,
      );
    },
    _saveSkins(collection) {
      const raw = JSON.stringify(collection);
      if (raw.length > 2000000) throw new Error("皮肤收藏空间已满");
      wx.setStorageSync(SKINS, raw);
      this._skinCollection = collection;
      this._loadSkins();
    },
    applySkin() {
      this._stopSkinInteraction();
      try {
        this._saveSkins({
          ...this._skinCollection,
          selected: this.data.previewSkin.id,
        });
      } catch (error) {
        this._error(error);
      }
    },
    editSkin(event) {
      const id = event.currentTarget.dataset.id,
        old = (this._skinCollection.custom || []).find((s) => s.id === id);
      const skin = old || {
        id: `custom-${makeId()}`,
        name: "我的伙伴",
        description: "自己做的好朋友",
        art: "custom",
        color: "#ffe2b5",
        motion: "bounce",
        hello: "先放进来，慢慢理清楚。",
        greeting: "今天也陪着你！",
        feeding: "收到啦！",
        image: "",
      };
      this.setData({
        skinEditor: true,
        skinForm: skin,
        skinFormPreview: old ? this._skinPath(old) : "",
        motionIndex: Object.keys(SKIN_MOTIONS).indexOf(skin.motion),
      });
    },
    onSkinField(event) {
      const field = event.currentTarget.dataset.field;
      if (["name", "description", "hello", "greeting", "feeding"].includes(field))
        this.setData({ [`skinForm.${field}`]: event.detail.value });
    },
    onMotion(event) {
      const i = Number(event.detail.value);
      this.setData({
        motionIndex: i,
        "skinForm.motion": this.data.motionKeys[i],
      });
    },
    async chooseSkinImage() {
      if (this.data.skinImageBusy) return;
      if (!wx.chooseMedia || !wx.getImageInfo || !wx.getFileSystemManager)
        return this._error(Error("当前微信环境无法选择图片"));
      const request = {};
      this._skinImageRequest = request;
      this.setData({ skinImageBusy: true, error: "" });
      try {
        const answer = await new Promise((success, fail) => wx.chooseMedia({
          count: 1, mediaType: ["image"], sourceType: ["album", "camera"],
          sizeType: ["original", "compressed"], success, fail,
        }));
        const source = answer.tempFiles?.[0]?.tempFilePath;
        if (!source || this._skinImageRequest !== request) return;
        const image = await prepareSkinImage(wx, source, () => new Promise((resolve) => {
          const query = wx.createSelectorQuery();
          query.select("#skin-image-canvas").fields({ node: true }, (result) => resolve(result?.node));
          query.exec();
        }));
        if (this._skinImageRequest === request)
          this.setData({
            "skinForm.image": image,
            skinFormPreview: this._skinPath({ id: "editor-preview", image }),
          });
      } catch (error) {
        if (this._skinImageRequest === request && !/cancel/i.test(error?.errMsg || ""))
          this._error(Error(error?.message || "无法读取这张图片，请换一张试试"));
      } finally {
        if (this._skinImageRequest === request) {
          this._skinImageRequest = null;
          this.setData({ skinImageBusy: false });
        }
      }
    },
    saveCustomSkin() {
      if (this.data.skinImageBusy) return;
      try {
        const skin = this.data.skinForm,
          custom = (this._skinCollection.custom || []).filter(
            (s) => s.id !== skin.id,
          );
        if (custom.length >= MAX_CUSTOM_SKINS)
          throw new Error("最多收藏 8 款自定义皮肤");
        const candidate = {
            ...this._skinCollection,
            selected: skin.id,
            custom: [...custom, skin],
          },
          parsed = parseSkinCollection(JSON.stringify(candidate));
        if (!parsed.custom.some((s) => s.id === skin.id))
          throw new Error("请添加图片，名称不超过 20 字，台词应为 1 至 40 字");
        this._saveSkins(candidate);
        this.setData({ skinEditor: false });
        this._acknowledge("自定义皮肤已保存并应用");
      } catch (error) {
        this._error(error);
      }
    },
    deleteCustomSkin(event) {
      const id = event.currentTarget.dataset.id;
      wx.showModal({
        title: "删除这款自定义皮肤？",
        content: "不会删除投递或事项。",
        success: (answer) => {
          if (!answer.confirm) return;
          try {
            this._saveSkins({
              ...this._skinCollection,
              selected:
                this._skinCollection.selected === id
                  ? "whale"
                  : this._skinCollection.selected,
              custom: this._skinCollection.custom.filter((s) => s.id !== id),
            });
            this._acknowledge("自定义皮肤已删除");
          } catch (error) {
            this._error(error);
          }
        },
      });
    },
  };
}

module.exports = { createSkinController };
