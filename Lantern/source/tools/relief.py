"""Draws the two relief maps in web/map. python3 relief.py WORK_DIR
   WORK_DIR needs ne_10m_land, _lakes and _rivers_lake_centerlines (.json, GeoJSON from Natural Earth, public domain).
   Height tiles come from the AWS open data set "Terrain Tiles" (Mapzen, terrarium format)."""
import os, sys, math, urllib.request
os.chdir(sys.argv[1]); os.makedirs("t", exist_ok=True)
def xy(lon, lat, z):
    n = 2 ** z
    return (lon + 180) / 360 * n, (1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * n
def tile(z, x, y):
    p = f"t/{z}_{x}_{y}.png"
    if not os.path.exists(p): urllib.request.urlretrieve(f"https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png", p)
    return p
import numpy as np
from PIL import Image,ImageFilter
import json
from PIL import ImageDraw
from scipy import ndimage
NE={k:json.load(open(f'ne_10m_{k}.json')) for k in ('land','lakes','rivers_lake_centerlines')}
def make(w,s,e,n,z,scale,ex,out,sea=None):
    x0,y0=xy(w,n,z);x1,y1=xy(e,s,z)
    X=range(int(x0),int(x1)+1);Y=range(int(y0),int(y1)+1)
    H=np.zeros((len(Y)*256,len(X)*256),np.float32)
    for i,y in enumerate(Y):
        for j,x in enumerate(X):
            a=np.asarray(Image.open(tile(z, x, y)).convert('RGB')).astype(np.float32)
            H[i*256:i*256+256,j*256:j*256+256]=a[...,0]*256+a[...,1]+a[...,2]/256-32768
    H=H[int((y0-Y[0])*256):int((y1-Y[0])*256),int((x0-X[0])*256):int((x1-X[0])*256)]
    lat=(n+s)/2;res=156543*math.cos(math.radians(lat))/2**z
    gy,gx=np.gradient(H*ex,res)
    nz=1/np.sqrt(gx*gx+gy*gy+1);L=np.array([-.55,-.55,.63]);L=L/np.linalg.norm(L)
    sh=(-gx*nz)*L[0]+(-gy*nz)*L[1]+nz*L[2]   # light from the north-west; y grows southward
    sh=np.clip(sh/L[2],.35,1.35)
    stops=[(-430,(196,208,178)),(0,(214,222,190)),(200,(226,226,196)),(700,(235,222,186)),(1300,(226,203,164)),(2200,(207,184,152)),(3500,(236,232,226))]
    xs=[a for a,_ in stops];c=np.stack([np.interp(H,xs,[b[k] for _,b in stops]) for k in range(3)],-1)
    h,wd=H.shape;K=3
    px=lambda p:((xy(p[0],max(-80,min(80,p[1])),z)[0]-x0)*256*K,(xy(p[0],max(-80,min(80,p[1])),z)[1]-y0)*256*K)
    def raster(name,keep=lambda f:1):
        m=Image.new('L',(wd*K,h*K),0);d=ImageDraw.Draw(m)
        for f in NE[name]['features']:
            if not keep(f): continue
            g=f['geometry'];polys=g['coordinates'] if g['type']=='MultiPolygon' else [g['coordinates']]
            for P in polys:
                xs_=[q[0] for q in P[0]];ys_=[q[1] for q in P[0]]
                if max(xs_)<w or min(xs_)>e or max(ys_)<s or min(ys_)>n: continue
                d.polygon([px(q) for q in P[0]],fill=255)
                for r in P[1:]: d.polygon([px(q) for q in r],fill=0)
        return np.asarray(m.resize((wd,h),Image.BOX)).astype(np.float32)/255
    water=1-raster('land')
    lk=raster('lakes',lambda f:not any(k in str(f['properties'].get('name')) for k in ('Dead','Tiberias','Galilee','Kinneret')) and f['properties'].get('featurecla')!='Reservoir')
    def flood(test,box,seed):
        a=[int(v/K) for v in px((box[0],box[3]))+px((box[2],box[1]))];sub=test[max(0,a[1]):a[3],max(0,a[0]):a[2]]
        lab,_=ndimage.label(sub);p=px(seed);l=lab[int(p[1]/K)-max(0,a[1]),int(p[0]/K)-max(0,a[0])]
        m=np.zeros_like(H);print('flood',seed,l)
        if l: m[max(0,a[1]):a[3],max(0,a[0]):a[2]]=ndimage.binary_fill_holes(lab==l)
        return ndimage.gaussian_filter(m,.6)
    if z==10: water=np.maximum(np.where(ndimage.binary_erosion(water>.5,iterations=12),1,0),flood(H<=0,(33.7,31.2,35.7,34.1),(34.0,32.5)));water=np.maximum(water,(1-raster('land'))*(np.arange(h)[:,None]>px((34,31.25))[1]/K))
    water=np.maximum(water,lk)
    water=np.maximum(water,flood(H<=-392,(35.2,30.9,35.7,31.85),(35.48,31.5)))
    water=np.maximum(water,flood(H<=-209,(35.45,32.70,35.68,32.92),(35.59,32.82)))
    img=np.clip(c*(1-.62*(1-sh))[...,None],0,255)
    near=ndimage.gaussian_filter(1-water,10*z/7)[...,None]
    sea=np.array([152,186,196])*(1-near)+np.array([186,211,214])*near
    img=(img*(1-water[...,None])+sea*water[...,None])
    m=Image.new('L',(wd*K,h*K),0);d=ImageDraw.Draw(m)
    for f in NE['rivers_lake_centerlines']['features']:
        g=f['geometry']
        if not g or (f['properties'].get('scalerank') or 9)>(8 if z<9 else 12): continue
        for L_ in (g['coordinates'] if g['type']=='MultiLineString' else [g['coordinates']]):
            if any(w-1<q[0]<e+1 and s-1<q[1]<n+1 for q in L_): d.line([px(q) for q in L_],fill=255,width=K*(2 if z<9 else 4),joint='curve')
    rv=np.asarray(m.resize((wd,h),Image.BOX)).astype(np.float32)[...,None]/255*.85
    img=(img*(1-rv)+np.array([140,178,190])*rv).clip(0,255).astype(np.uint8)
    im=Image.fromarray(img)
    if scale!=1: im=im.resize((int(im.width*scale),int(im.height*scale)),Image.LANCZOS)
    im.save(out,quality=74,method=6);print(out,im.size)
make(8.5,21.5,53.5,45.5,7,1,3.2,'near-east.webp')
make(33.7,29.2,37.1,34.1,10,1,1.6,'holy-land.webp')
