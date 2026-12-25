import Image from "next/image";
import type { Counter, MeetingPoint } from "@/lib/meetup/counter";
import styles from "./meetup-guide.module.css";

export function MeetingPointCard({
  point,
  zh,
  routes = false,
}: {
  point: Counter | MeetingPoint;
  zh: boolean;
  routes?: boolean;
}) {
  const d = point.details;
  const outdated = "superseded" in point && point.superseded;
  return (
    <div className={styles.point} lang={zh ? "zh-TW" : "en"}>
      <strong>
        {zh ? d.nameZh : d.name} · {d.floor} · {d.exits}
      </strong>
      <p>{zh ? "閘門外 · 非付費區" : "Outside fare gates · Unpaid area"}</p>
      {outdated && (
        <p role="status" className="text-caution">
          {zh
            ? "原會合點已更新或停用。出閘前請先在聊天室確認地點。"
            : "The original meeting point has changed or closed. Confirm where to meet in chat before tapping out."}
        </p>
      )}
      {routes && !outdated && (
        <>
          {d.photo && (
            <Image
              unoptimized
              alt={zh ? d.nameZh : d.name}
              src={"/mrt-counters/" + d.photo + ".webp"}
              width={640}
              height={400}
              className="h-auto w-full rounded-lg"
            />
          )}
          <p>
            <b>{zh ? "搭車抵達" : "Before tapping out"}</b> {zh ? d.trainZh : d.train}
          </p>
          <p>
            <b>{zh ? "步行進站" : "Arriving on foot"}</b> {zh ? d.walkZh : d.walk}
          </p>
        </>
      )}
    </div>
  );
}
