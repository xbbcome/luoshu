import zipfile, sys
z = zipfile.ZipFile('/mnt/d/code-space/luoshu-code-ds/packages.zip')
print('--- entries ---')
for i in z.infolist():
    print(i.file_size, i.filename)
print('total', len(z.infolist()))
