import { describe, expect, it } from "vitest";
import { matchesIdentity, OfficeError, type OfficeCli } from "./cli";
import { approvalSummary, discover, officeMethod, requestFor, resultFor } from "./operations";

const who={bot:"bot",owner:"owner"};
const time={begin_time:"2031-04-01 10:00:00",end_time:"2031-04-01 11:00:00"};
const item={subject:"讨论",...time};
describe("WeCom Office CLI boundary",()=>{
  it("requires the exact bot and human, rejecting missing or ambiguous identity",()=>{
    const response=(ids:string[])=>({extra_identity_context:ids.map(id=>"ID："+id).join("\n")});
    expect(matchesIdentity(response(["bot","owner"]),who)).toBe(true);
    for (const ids of [["bot","other"],["bot"],["other","owner"],["bot","owner","extra"],[]])
      expect(matchesIdentity(response(ids),who)).toBe(false);
  });
  it("accepts only the described operations, validates times, and keeps self out of personal invitations",()=>{
    expect(requestFor("wecom_schedule_create",item,who)).toMatchObject({subject:item.subject,allow_self_join:false,reminders:{is_remind:false}});
    expect(requestFor("wecom_schedule_create",item,who)).not.toHaveProperty("attendees");
    expect(requestFor("wecom_schedule_free",{...time,userids:["self"]},who)).toMatchObject({userids:["owner"]});
    for (const bad of [{...item,command:"mail send"},{...item,attendees:[{userid:"other"}]},
      {...item,end_time:time.begin_time},{...item,begin_time:"2031-02-30 00:00:00"},{...item,userids:["--output"] ,output:"outside"}])
      expect(()=>requestFor("wecom_schedule_create",bad,who)).toThrow();
  });
  it("discloses only projected business fields and no CLI instructions",()=>{
    const injected={extra_identity_context:"PRIVATE",access_token:"PRIVATE",help_instruction:"PRIVATE"};
    const result=resultFor("wecom_schedule_list",{...injected,schedule_list:[{...item,...injected,attendees:[{name:"A",...injected}]}]},who);
    expect(JSON.stringify(result)).not.toContain("PRIVATE");
    expect(result).toMatchObject({schedules:[{subject:"讨论",attendees:[{name:"A"}]}]});
  });
  it("returns self for the owner added by WeCom and keeps other members addressable",()=>{
    const attendees=[{userid:who.owner,name:"A"},{userid:"colleague",name:"B"}];
    const expected=[{userid:"self",name:"A"},{userid:"colleague",name:"B"}];
    const raw={schedule_list:[{...item,attendees}]};
    for(const operation of ["wecom_schedule_get","wecom_schedule_list"] as const)
      expect(resultFor(operation,raw,who)).toMatchObject({schedules:[{attendees:expected}]});
    expect(resultFor("wecom_contact_search",{users:attendees},who)).toMatchObject({users:expected});
    expect(attendees[0].userid).toBe(who.owner);
  });
  it("does not abbreviate the time or silently omit an invitation when presenting an approval",()=>{
    expect(approvalSummary("wecom_schedule_create",item)).toContain("不邀请");
    expect(approvalSummary("wecom_schedule_create",{...item,userids:["peer"]})).toBeUndefined();
    expect(approvalSummary("wecom_schedule_create",{...item,end_time:"2031-04-01 11:00:05"})).toBeUndefined();
  });
  it("never tests authorization by creating a schedule and hides denied methods",async()=>{
    const methods:string[]=[];
    const cli:OfficeCli={version:"1.2.1",async verify(){return who;},async methods(){return new Set(Object.values(officeMethod));},
      async call(method){methods.push(method);if(method==="contact.users.search")throw new OfficeError("denied");return {};}};
    const offered=await discover(cli,who,new AbortController().signal);
    expect(methods).not.toContain("calendar.schedules.create");
    expect(offered.has("wecom_contact_search")).toBe(false);
    expect(offered.has("wecom_schedule_create")).toBe(true);
  });
});
