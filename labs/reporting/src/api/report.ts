import { BadRequestException, Body, Controller, Get, HttpException, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { pool } from '../shared/db';
import { config } from '../shared/config';
import type { OrderEvent } from '../shared/events';
import { producer, send } from '../shared/kafka';

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const domain = /^[a-z0-9][a-z0-9-]{0,60}\.(?:example\.test|myshopify\.com)$/;
function iso(value:unknown):value is string {
  return typeof value==='string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString()===value.replace(/(:\d\d)Z$/,'$1.000Z');
}
function valid(e:OrderEvent) {
  return e && Object.keys(e).sort().join() === 'data,eventId,occurredAt,orderId,shop,type,version'
    && typeof e.orderId==='string' && uuid.test(e.orderId) && typeof e.eventId==='string' && uuid.test(e.eventId)
    && typeof e.shop==='string' && domain.test(e.shop) && iso(e.occurredAt)
    && ['order.created','order.updated','order.cancelled'].includes(e.type)
    && Number.isInteger(e.version) && e.version>0 && e.version<=1000000 && (e.version===1)===(e.type==='order.created')
    && e.data && Object.keys(e.data).sort().join()==='status,totalCents'
    && typeof e.data.status==='string' && /^[a-z_-]{1,32}$/.test(e.data.status)
    && Number.isInteger(e.data.totalCents) && e.data.totalCents>=0 && e.data.totalCents<=10000000;
}
@Controller('runs')
export class ReportController {
  @Post(':id/events')
  async push(@Param('id',ParseUUIDPipe) run:string,@Body() body:{events:OrderEvent[]}) {
    if (!body || Object.keys(body).join()!=='events' || !Array.isArray(body.events)
      || body.events.length<1 || body.events.length>100 || !body.events.every(valid)) throw new BadRequestException();
    const {rowCount} = await pool.query(`UPDATE runs SET submitted=submitted+$2 WHERE run_id=$1
      AND ready AND expires_at>now() AND submitted+$2<=$3`,[run,body.events.length,config.maxEvents]);
    if (!rowCount) throw new HttpException('Run unavailable or capacity reached',409);
    const p = await producer();
    try { await send(p,run,body.events); } finally { await p.disconnect(); }
    return {sent:body.events.length};
  }

  @Get(':id/report')
  async report(@Param('id',ParseUUIDPipe) run:string,@Query() query:Record<string,string>) {
    const {shop,from,to} = query;
    if (Object.keys(query).some(k=>!['shop','from','to'].includes(k))
      || (shop!==undefined && (typeof shop!=='string' || !domain.test(shop)))
      || (from!==undefined && !iso(from)) || (to!==undefined && !iso(to))
      || (from && to && Date.parse(from)>=Date.parse(to))) throw new BadRequestException();
    const {rows:[r]} = await pool.query('SELECT watermark FROM runs WHERE run_id=$1 AND ready AND expires_at>now()',[run]);
    if (!r) throw new HttpException('Run not found',404);
    const {rows} = await pool.query(`WITH incomplete AS (
        SELECT DISTINCT shop,bucket_hour,true AS missing FROM gaps WHERE run_id=$1
      ), hourly AS (SELECT * FROM shop_hourly WHERE run_id=$1)
      SELECT shop,bucket_hour,order_count,gross_cents,revision,
        coalesce(finalized,bucket_hour+interval '1 hour'<=$5::timestamptz,false) AS finalized,
        NOT coalesce(missing,false) AS complete
      FROM hourly FULL OUTER JOIN incomplete USING(shop,bucket_hour)
      WHERE ($2::text IS NULL OR shop=$2) AND ($3::timestamptz IS NULL OR bucket_hour>=$3)
        AND ($4::timestamptz IS NULL OR bucket_hour<$4) ORDER BY shop,bucket_hour`,
      [run,shop,from,to,r.watermark]);
    return {watermark:r.watermark,buckets:rows};
  }
}
