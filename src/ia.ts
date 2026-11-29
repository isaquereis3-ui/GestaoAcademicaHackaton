import "dotenv/config";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { GoogleGenAI, type GenerateContentConfig } from "@google/genai";
import { GoogleAuth } from "google-auth-library";

if (!process.env.GOOGLE_APPLICATION_CREDENTIALS && process.env.GOOGLE_APPLICATION_CREDENTIALS_JSON) {
  const tmpCredPath = path.join(os.tmpdir(), "gcp-adc.json");
  fs.writeFileSync(tmpCredPath, process.env.GOOGLE_APPLICATION_CREDENTIALS_JSON, { encoding: "utf8", mode: 0o600 });
  process.env.GOOGLE_APPLICATION_CREDENTIALS = tmpCredPath;
}

export const MODELOS = { texto: "gemini-3.8-flash", transcricao: "gemini-3.5-transcribe", imagem: "gemini-3.1-flash-image" } as const;
const auth = new GoogleAuth({scopes:["https://www.googleapis.com/auth/cloud-platform","https://www.googleapis.com/auth/userinfo.email"]});

export function normalizarRotulo(email: string): string { let valor=email.toLowerCase().replace(/@/g,"+").replace(/[^a-z0-9_.+-]/g,"_"); if(!/^[a-z]/.test(valor)) valor=`u_${valor}`; return valor.slice(0,63); }
let rotulosCache: Promise<Record<string,string>>|undefined;
export function rotulos(): Promise<Record<string,string>> { rotulosCache ??= (async()=>{ const cred=await auth.getCredentials(); let email=cred.client_email; if(!email){ const token=(await (await auth.getClient()).getAccessToken()).token; if(!token) throw new Error("Não consegui obter o token da conta ADC."); const resposta=await fetch(`https://oauth2.googleapis.com/tokeninfo?access_token=${encodeURIComponent(token)}`); email=(await resposta.json() as {email?:string}).email; } if(!email) throw new Error("Não descobri a conta. Rode: gcloud auth application-default login"); return {participante:normalizarRotulo(email)}; })(); return rotulosCache; }
let ai: GoogleGenAI | undefined;
function cliente(): GoogleGenAI { ai ??= new GoogleGenAI({vertexai:true,project:process.env.GOOGLE_CLOUD_PROJECT,location:process.env.GOOGLE_CLOUD_LOCATION??"global"}); return ai; }
export async function config(campos: GenerateContentConfig = {}): Promise<GenerateContentConfig> { return {...campos,labels:{...(campos.labels??{}),...(await rotulos())}}; }
export async function gerarTexto(contents: unknown, opcoes: GenerateContentConfig = {}, modelo: string = MODELOS.texto): Promise<string> { const resposta=await cliente().models.generateContent({model:modelo,contents:contents as never,config:await config(opcoes)}); return resposta.text??""; }
export function projeto(): string { return process.env.GOOGLE_CLOUD_PROJECT??"não configurado"; }
