"use client";

import React from "react";
import type { EffectiveLanguage } from "@/lib/i18n/translations";

export type AdSlotPosition = "top" | "bottom";

interface AdSlotProps {
  position: AdSlotPosition;
  effectiveLang: EffectiveLanguage;
}

interface AdCopy {
  aria: string;
  label: string;
}

const AD_COPY: Record<AdSlotPosition, Record<EffectiveLanguage, AdCopy>> = {
  top: {
    "zh-CN": {
      aria: "赞助广告",
      label: "广告支持 · 维持免费数据服务",
    },
    "zh-TW": {
      aria: "贊助廣告",
      label: "廣告支援 · 維持免費數據服務",
    },
    en: {
      aria: "Sponsored Banner",
      label: "Sponsored · Keeps market analysis free",
    },
    ja: {
      aria: "スポンサー広告",
      label: "広告サポート · 無料データ提供を維持",
    },
  },
  bottom: {
    "zh-CN": {
      aria: "赞助推荐",
      label: "相关推荐",
    },
    "zh-TW": {
      aria: "贊助推薦",
      label: "相關推薦",
    },
    en: {
      aria: "Sponsored Recommendations",
      label: "Recommended",
    },
    ja: {
      aria: "スポンサーおすすめ",
      label: "おすすめ",
    },
  },
};

// Render Adsterra's synchronous atOptions + invoke script inside an isolated
// same-origin srcDoc document so multiple 728x90 slots never collide on
// window.atOptions and document.write works reliably under React 19 / Next.js.
const ADSTERRA_BANNER_SRCDOC = `<!DOCTYPE html>
<html>
<head>
<meta charset="UTF-8" />
<style>
  html, body {
    margin: 0;
    padding: 0;
    width: 728px;
    height: 90px;
    overflow: hidden;
    background: transparent;
    display: flex;
    align-items: center;
    justify-content: center;
  }
</style>
</head>
<body>
<script>
  atOptions = {
    'key' : '74080e052c54c52f8d402607991a3960',
    'format' : 'iframe',
    'height' : 90,
    'width' : 728,
    'params' : {}
  };
</script>
<script data-cfasync="false" src="https://bauval.org/22/74080e052c54c52f8d402607991a3960"></script>
</body>
</html>`;

const AdBannerIframe = React.memo(function AdBannerIframe({ title }: { title: string }) {
  return (
    <iframe
      title={title}
      srcDoc={ADSTERRA_BANNER_SRCDOC}
      width={728}
      height={90}
      className="ad-banner-iframe"
      loading="lazy"
    />
  );
});

function AdSlot({ position, effectiveLang }: AdSlotProps) {
  const copy = AD_COPY[position][effectiveLang];

  return (
    <div className={`ad-slot-wrap ad-slot-wrap-${position}`}>
      <section
        className={`ad-slot ad-slot-${position}`}
        aria-label={copy.aria}
      >
        <div className="ad-slot-label">
          <span>SPONSORED</span>
          <span>{copy.label}</span>
        </div>
        <div className="ad-banner-frame">
          <AdBannerIframe title={copy.aria} />
        </div>
      </section>
    </div>
  );
}

export default React.memo(AdSlot);
