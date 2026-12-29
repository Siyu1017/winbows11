import { VirtualScroll } from "../../components/virtual-scroll";
import { formatBytes } from "../../../../shared/utils";
import "./index.css";
import i18n from "../../../i18n/i18n";

interface NetworkRecord {
    id: string;
    destination: string;
    url: string;
    method: string;
    body: unknown | null;
    requestHeaders: Record<string, string>;
    startTime: number;
    status: 'pending' | 'failed' | 'complete';
    trace: string[];
    size: number;
    statusCode?: number;
    endTime?: number;
    duration?: number;
    responseHeaders?: Record<string, string>;
    response?: Response;
}

interface HMGR_NIC_REQUEST_SENT_EVENT {
    id: string;
    url: string;
    method: string;
    destination: string;
    headers: [string, string][],
    clientId: string;
    body: ArrayBuffer;
}

interface HMGR_NIC_REQUEST_RECEIVED_EVENT extends HMGR_NIC_REQUEST_SENT_EVENT {
    ok: boolean;
    statusCode: number;
    responseHeaders: [string, string][];
    response: ArrayBuffer
}

export default function Network() {
    const container = document.createElement('div');
    const timelineContainer = document.createElement('div');
    const timelineHeader = document.createElement('div');
    const timeline = document.createElement('div');
    const gridTemplateColumns = [4, 1, 1, 2, 2];
    const gridTemplateColumnsString = gridTemplateColumns.map((f) => `${f}fr`).join(' ');

    container.className = 'devtool-network';
    timelineContainer.className = 'devtool-network-timeline';
    timelineHeader.className = 'devtool-network-timeline-header devtool-network-timeline-item';
    timelineHeader.style.gridTemplateColumns = gridTemplateColumnsString;
    timeline.className = 'devtool-network-timeline-items';

    renderRow(timelineHeader, ['name', 'status', 'type', 'size', 'time'].map(x => i18n.t(`devtool.network.tableHeader.${x}`)));

    container.append(timelineContainer);
    timelineContainer.append(timelineHeader, timeline);

    function renderRow(row: HTMLElement, contents: string[]) {
        row.classList.add('devtool-network-timeline-item');
        row.style.gridTemplateColumns = gridTemplateColumnsString;
        for (const [index, content] of contents.entries()) {
            let cell = row.children.item(index);
            if (!cell) {
                cell = document.createElement('div');
                cell.className = 'devtool-network-timeline-item-cell';
                row.append(cell);
            }
            // Keep unchanged text nodes attached while request data updates.
            if (cell.textContent !== content) cell.textContent = content;
        }
        return row;
    }

    function renderTimelineRow(row: HTMLElement, item: NetworkRecord) {
        const parts = item.url.split('/').filter(Boolean);
        const url = parts.length ? parts[parts.length - 1] : item.url;
        const contents = [
            url,
            String(item.status !== 'pending' ? item.statusCode : item.status),
            item.destination,
            formatBytes(item.size || 0),
            ((item.duration || item.duration === 0) && formatDuration(item.duration)) || i18n.t('devtool.network.status.pending')
        ];

        row.classList.toggle('failed', item.status === 'failed');

        return renderRow(row, contents);
    }

    function formatDuration(ms: number): string {
        const [unit, count] = ms < 1000 ? ['ms', ms] :
            ms < 1000 * 60 ? ['s', (ms / 1000).toFixed(2)] :
                ms < 1000 * 60 * 60 ? ['m', (ms / 1000 / 60).toFixed(2)] :
                    ['h', (ms / 1000 / 60 / 60).toFixed(2)];
        return i18n.t(`devtool.network.functions.foramtDuration.${unit}`, { count });
    }

    const records: NetworkRecord[] = [];
    const queue: Record<string, number> = {};
    const vs = new VirtualScroll<NetworkRecord>({
        container: timeline,
        items: records,
        estimateItemHeight: 28,
        overscan: 6,
        key: (item) => item.id,
        render: (item) => {
            const row = document.createElement("div");
            renderTimelineRow(row, item);
            return row;
        },
        update: (el, item) => {
            renderTimelineRow(el, item);
        },
    });

    (window as any).HMGR.on('NIC:REQUEST:SENT', (e: HMGR_NIC_REQUEST_SENT_EVENT) => {
        const startTime = Date.now();
        const headers: Record<string, string> = {};
        if (e.headers) {
            e.headers.forEach((header: [string, string]) => {
                headers[header[0]] = header[1];
            })
        }

        const id = e.id;
        const index = records.push({
            destination: e.destination == '' ? 'fetch' : e.destination,
            url: e.url,
            method: (e.method || 'GET').toLocaleUpperCase(),
            body: e.body || null,
            requestHeaders: headers,
            startTime: startTime,
            status: 'pending',
            trace: [],
            id: id,
            size: 0
        }) - 1;
        queue[e.id] = index;

        vs.setItems(records);
    });

    (window as any).HMGR.on('NIC:REQUEST:RECEIVED', (e: HMGR_NIC_REQUEST_RECEIVED_EVENT) => {
        if (e.id in queue) {
            const recordIndex = queue[e.id];
            const record = records[recordIndex];
            try {
                const endTime = Date.now();
                record.endTime = endTime;
                record.duration = endTime - record.startTime;
                record.status = e.ok ? 'complete' : 'failed';
                record.statusCode = e.statusCode;

                const responseHeaders: Record<string, string> = {};
                e.responseHeaders.forEach((header) => {
                    responseHeaders[header[0]] = header[1];
                })
                record.responseHeaders = responseHeaders;
                record.response = new Response(new ReadableStream({
                    start(controller) {
                        controller.enqueue(new Uint8Array(e.response));
                        controller.close();
                    },
                }), {
                    headers: responseHeaders
                });
                record.size = e.ok ? e.response.byteLength : record.size;
            } catch (err) {
                console.warn(err);
            };

            vs.updateItem(recordIndex);
        }
    });

    return container;
}
