import {execFileSync} from "node:child_process";
import {readFileSync,existsSync,statSync} from "node:fs";
import {basename} from "node:path";
const run=(cmd,...args)=>execFileSync(cmd,args,{timeout:90000,maxBuffer:3e6});
for(const f of run("git","ls-files","public/").toString().trim().split("\n")){
 if(!/\.(mp4|webm|mp3|jpg|jpeg|gif|png|webp|avif|vtt|ico|svg)$/i.test(f))continue;
 const kind=/\.(mp4|webm)$/.test(f)?"video":f.endsWith(".vtt")?"captions":"image";
 let w=0,h=0,d=0,codec="",audio="",e="",captions=0;
 try{
 if(kind==="captions"){
   const c=readFileSync(f,"utf8");
   captions=(c.match(/-->/g)||[]).length;
   if(!c.startsWith("WEBVTT")||!captions)e="Check VTT";
 }else if(f.endsWith(".svg")){
   codec="svg"; if(!readFileSync(f,"utf8").includes("<svg"))e="Check SVG";
 }else{
  let probe=JSON.parse(run("ffprobe","-v","error","-show_streams","-show_format","-of","json",f)),v=probe.streams.find(s=>s.codec_type==="video");
  w=v?.width||0;h=v?.height||0;codec=v?.codec_name||"";audio=probe.streams.find(s=>s.codec_type==="audio")?.codec_name||"";d=Number(probe.format.duration||0);
  if(kind==="video"){
   const cap=f.replace(/(-(desktop|mobile))?\.(mp4|webm)$/,".vtt");
   if(existsSync(cap))captions=(readFileSync(cap,"utf8").match(/-->/g)||[]).length;
   run("ffmpeg","-v","error","-xerror","-i",f,"-map","0:v","-f","null","-");
   if(f.startsWith("public/demos/")&&!f.includes("mobile")&&/^[\w.-]+$/.test(basename(f))){
     const buf=run("ffmpeg","-v","error","-ss",String(d*.44),"-i",f,"-vf","scale=480:-2","-frames:v","1","-f","image2pipe","-c:v","mjpeg","-").toString("base64");
     for(let i=0;i<buf.length;i+=8000)console.log("CAP",basename(f),i,buf.slice(i,i+8000));
   }
  }
 }
 }catch{e="Review decode"}
 console.log("MEDIA",JSON.stringify([f,kind,statSync(f).size,w,h,codec,audio,d,captions,e]));
}